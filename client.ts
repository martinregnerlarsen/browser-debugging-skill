import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import * as fs from "node:fs";
import * as path from "node:path";

// --- Types ---
interface ConnectOptions {
  context: string;
}

interface PageOptions {
  viewport?: { width: number; height: number };
}

interface ConsoleLogEntry {
  level: string;
  text: string;
  timestamp: number;
}

interface NetworkLogEntry {
  url: string;
  method: string;
  status: number | null;
  duration: number;
  failed: boolean;
  error?: string;
}

interface StateFile {
  cdpEndpoint: string;
  httpPort: number;
  pid: number;
  timestamp: number;
}

// --- Constants ---
const BASE_DIR = path.join(process.env.TMPDIR ?? "/tmp", "browser-debug");
const HTTP_TIMEOUT_MS = 5000;
const CONNECT_POLL_MS = 500;
const CONNECT_TIMEOUT_MS = 10_000;
const CONTEXT_ID_RE = /^[a-zA-Z0-9-]+$/;

// --- HTTP Helper ---
async function httpRequest(
  port: number,
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const url = `http://127.0.0.1:${port}${path}`;
  const options: RequestInit = {
    method,
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  };
  if (body !== undefined) {
    options.body = JSON.stringify(body);
  }
  const resp = await fetch(url, options);
  const text = await resp.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text}`);
    throw new Error(`Invalid JSON response from server: ${text.slice(0, 200)}`);
  }
  if (!resp.ok) {
    throw new Error(
      (data as { error?: string }).error ?? `HTTP ${resp.status}`
    );
  }
  return data;
}

// --- State File ---
function stateFilePath(contextId: string): string {
  return path.join(BASE_DIR, `server-${contextId}.json`);
}

function readStateFile(contextId: string): StateFile | null {
  const filePath = stateFilePath(contextId);
  if (!fs.existsSync(filePath)) return null;

  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }

  let state: StateFile;
  try {
    state = JSON.parse(raw) as StateFile;
  } catch {
    try {
      fs.unlinkSync(filePath);
    } catch {
      /* already gone */
    }
    return null;
  }

  if (!state.cdpEndpoint || !state.httpPort || !state.pid || !state.timestamp) {
    try {
      fs.unlinkSync(filePath);
    } catch {
      /* already gone */
    }
    throw new Error(
      `Stale state file for context "${contextId}" (missing required fields). Deleted. Restart the server.`
    );
  }
  return state;
}

async function waitForStateFile(contextId: string): Promise<StateFile> {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = readStateFile(contextId);
    if (state) return state;
    await new Promise((r) => setTimeout(r, CONNECT_POLL_MS));
  }
  throw new Error(
    `No server found for context "${contextId}". Start the server first.`
  );
}

// --- Page Resolution ---
async function resolvePageByTargetId(
  browser: Browser,
  targetId: string,
  name: string
): Promise<Page> {
  const session = await browser.newBrowserCDPSession();
  let targetUrl: string | undefined;
  try {
    const { targetInfos } = await session.send("Target.getTargets");
    for (const info of targetInfos) {
      if (info.targetId === targetId) {
        targetUrl = info.url;
        break;
      }
    }
  } finally {
    await session.detach();
  }

  if (!targetUrl) {
    throw new Error(
      `Target ${targetId} not found in CDP. Page may have crashed.`
    );
  }

  const contexts = browser.contexts();
  if (contexts.length === 0) {
    throw new Error("No browser contexts available");
  }
  const allPages = contexts[0].pages();
  const candidates = allPages.filter((p) => p.url() === targetUrl);

  if (candidates.length === 0) {
    throw new Error(
      `No Playwright page found matching URL "${targetUrl}" for target ${targetId}`
    );
  }

  if (candidates.length === 1) {
    return candidates[0];
  }

  for (const page of candidates) {
    try {
      const pageName = await page.evaluate(
        () => (window as any).__browserDebugName
      );
      if (pageName === name) {
        return page;
      }
    } catch {
      // Page may not have the marker yet
    }
  }

  throw new Error(
    `Could not disambiguate ${candidates.length} pages with URL "${targetUrl}" for name "${name}"`
  );
}

// --- Client ---
class BrowserClient {
  private browser: Browser;
  private httpPort: number;
  private contextId: string;

  constructor(browser: Browser, httpPort: number, contextId: string) {
    this.browser = browser;
    this.httpPort = httpPort;
    this.contextId = contextId;
  }

  async page(name: string, options?: PageOptions): Promise<Page> {
    const result = (await httpRequest(this.httpPort, "POST", "/page", {
      name,
      viewport: options?.viewport,
    })) as { targetId: string; url: string; created: boolean };

    try {
      return await resolvePageByTargetId(
        this.browser,
        result.targetId,
        name
      );
    } catch {
      const retry = (await httpRequest(this.httpPort, "POST", "/page", {
        name,
        viewport: options?.viewport,
      })) as { targetId: string; url: string; created: boolean };

      return await resolvePageByTargetId(
        this.browser,
        retry.targetId,
        name
      );
    }
  }

  async list(): Promise<string[]> {
    const result = (await httpRequest(
      this.httpPort,
      "GET",
      "/pages"
    )) as { pages: string[] };
    return result.pages;
  }

  async close(name: string): Promise<void> {
    await httpRequest(
      this.httpPort,
      "DELETE",
      `/page/${encodeURIComponent(name)}`
    );
  }

  async closeAll(): Promise<void> {
    await httpRequest(this.httpPort, "DELETE", "/pages");
  }

  async shutdown(): Promise<void> {
    await httpRequest(this.httpPort, "POST", "/shutdown");
  }

  async consoleLogs(name: string): Promise<ConsoleLogEntry[]> {
    const result = (await httpRequest(
      this.httpPort,
      "GET",
      `/console/${encodeURIComponent(name)}`
    )) as { logs: ConsoleLogEntry[] };
    return result.logs;
  }

  async networkLogs(
    name: string,
    options?: { failedOnly?: boolean }
  ): Promise<NetworkLogEntry[]> {
    const query = options?.failedOnly ? "?failedOnly=true" : "";
    const result = (await httpRequest(
      this.httpPort,
      "GET",
      `/network/${encodeURIComponent(name)}${query}`
    )) as { requests: NetworkLogEntry[] };
    return result.requests;
  }

  screenshotDir(): string {
    return path.join(BASE_DIR, this.contextId);
  }

  async disconnect(): Promise<void> {
    try {
      await this.browser.close();
    } catch {
      // Best-effort
    }
  }
}

// --- Public API ---
export async function connect(options: ConnectOptions): Promise<BrowserClient> {
  const { context: contextId } = options;

  if (!CONTEXT_ID_RE.test(contextId)) {
    throw new Error(
      `Invalid context ID "${contextId}". Must be alphanumeric + hyphens only.`
    );
  }

  const state = await waitForStateFile(contextId);

  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(state.cdpEndpoint);
  } catch (err) {
    // Check if server PID is still alive before deleting state file
    let pidAlive = false;
    try {
      process.kill(state.pid, 0);
      pidAlive = true;
    } catch {
      // PID is dead
    }
    if (!pidAlive) {
      try {
        fs.unlinkSync(stateFilePath(contextId));
      } catch {
        // Already deleted
      }
    }
    throw new Error(
      `Server for context "${contextId}" is no longer running. Restart it.`
    );
  }

  const screenshotDir = path.join(BASE_DIR, contextId);
  fs.mkdirSync(screenshotDir, { recursive: true });

  return new BrowserClient(browser, state.httpPort, contextId);
}
