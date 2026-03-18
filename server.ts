import { chromium } from "playwright";
import * as http from "node:http";
import * as fs from "node:fs";
import * as path from "node:path";
import * as net from "node:net";
import { execSync } from "node:child_process";
import type { BrowserContext, Page, Request as PwRequest } from "playwright";

// --- Constants ---
const MAX_LOG_ENTRIES = 1000;
const CDP_LAUNCH_RETRIES = 3;
const NAV_TIMEOUT_MS = 30_000;
const BASE_DIR = path.join(process.env.TMPDIR ?? "/tmp", "browser-debug");
const CONTEXT_ID_RE = /^[a-zA-Z0-9-]+$/;

// --- Types ---
interface PageEntry {
  page: Page;
  targetId: string;
  consoleLogs: Array<{ level: string; text: string; timestamp: number }>;
  networkLogs: Array<{
    url: string;
    method: string;
    status: number | null;
    duration: number;
    failed: boolean;
    error?: string;
  }>;
  requestStartTimes: WeakMap<PwRequest, number>;
}

interface StateFile {
  cdpEndpoint: string;
  httpPort: number;
  pid: number;
  timestamp: number;
}

// --- Globals ---
let context: BrowserContext;
const pages = new Map<string, PageEntry>();

// --- CLI Parsing ---
function parseArgs(): { contextId: string; headless: boolean } {
  const args = process.argv.slice(2);
  let contextId: string | undefined;
  let headless = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--context" && args[i + 1]) {
      contextId = args[++i];
    } else if (args[i] === "--headless") {
      headless = true;
    }
  }

  if (!contextId) {
    console.error("Usage: npx tsx server.ts --context <id> [--headless]");
    process.exit(1);
  }
  if (!CONTEXT_ID_RE.test(contextId)) {
    console.error(
      `Invalid context ID "${contextId}". Must be alphanumeric + hyphens only.`
    );
    process.exit(1);
  }

  return { contextId, headless };
}

// --- Orphan Protection ---
function stateFilePath(contextId: string): string {
  return path.join(BASE_DIR, `server-${contextId}.json`);
}

function checkOrphan(contextId: string): void {
  const filePath = stateFilePath(contextId);
  if (!fs.existsSync(filePath)) return;

  let state: StateFile;
  try {
    state = JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch {
    fs.unlinkSync(filePath);
    return;
  }

  let pidAlive = false;
  try {
    process.kill(state.pid, 0);
    pidAlive = true;
  } catch {
    // PID is dead
  }

  if (!pidAlive) {
    fs.unlinkSync(filePath);
    return;
  }

  try {
    const cmd = execSync(`ps -p ${state.pid} -o command=`, {
      encoding: "utf-8",
    }).trim();
    if (cmd.includes("server.ts") && cmd.includes(`--context ${contextId}`)) {
      console.error(
        `Server for context ${contextId} is already running (PID ${state.pid}). Use client.shutdown() to stop it first.`
      );
      process.exit(1);
    }
  } catch {
    // ps failed
  }

  fs.unlinkSync(filePath);
}

// --- Port & Launch ---
async function findAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to get port")));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function fetchCdpEndpoint(cdpPort: number): Promise<string> {
  const url = `http://127.0.0.1:${cdpPort}/json/version`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const data = (await resp.json()) as { webSocketDebuggerUrl: string };
  return data.webSocketDebuggerUrl;
}

async function launchBrowser(
  contextId: string,
  headless: boolean
): Promise<{ ctx: BrowserContext; cdpEndpoint: string }> {
  const userDataDir = path.join(BASE_DIR, contextId, "user-data");
  fs.mkdirSync(userDataDir, { recursive: true });

  for (let attempt = 1; attempt <= CDP_LAUNCH_RETRIES; attempt++) {
    const cdpPort = await findAvailablePort();
    const ctx = await chromium.launchPersistentContext(userDataDir, {
      headless,
      args: [`--remote-debugging-port=${cdpPort}`],
    });
    ctx.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);

    try {
      const cdpEndpoint = await fetchCdpEndpoint(cdpPort);
      return { ctx, cdpEndpoint };
    } catch (err) {
      console.error(
        `CDP port ${cdpPort} not reachable (attempt ${attempt}/${CDP_LAUNCH_RETRIES}). Retrying...`
      );
      try {
        await ctx.close();
      } catch {
        // Best-effort close
      }
      if (attempt === CDP_LAUNCH_RETRIES) {
        throw new Error(
          `Failed to bind CDP port after ${CDP_LAUNCH_RETRIES} attempts: ${err}`
        );
      }
    }
  }

  throw new Error("Launch failed");
}

// --- State File ---
function writeStateFile(contextId: string, state: StateFile): void {
  const filePath = stateFilePath(contextId);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  fs.renameSync(tmpPath, filePath);
}

function deleteStateFile(contextId: string): void {
  try {
    fs.unlinkSync(stateFilePath(contextId));
  } catch {
    // Already deleted
  }
}

// --- Page Management ---
async function getTargetId(page: Page): Promise<string> {
  const session = await page.context().newCDPSession(page);
  try {
    const info = await session.send("Target.getTargetInfo");
    return info.targetInfo.targetId;
  } finally {
    await session.detach();
  }
}

function pushLog<T>(arr: T[], entry: T): void {
  arr.push(entry);
  if (arr.length > MAX_LOG_ENTRIES) {
    arr.shift();
  }
}

async function createPage(
  name: string,
  viewport?: { width: number; height: number }
): Promise<PageEntry> {
  const page = await context.newPage();
  const targetId = await getTargetId(page);

  await page.addInitScript(
    (n: string) => {
      (window as any).__browserDebugName = n;
    },
    name
  );
  await page.evaluate(
    (n: string) => {
      (window as any).__browserDebugName = n;
    },
    name
  );

  if (viewport) {
    await page.setViewportSize(viewport);
  }

  const entry: PageEntry = {
    page,
    targetId,
    consoleLogs: [],
    networkLogs: [],
    requestStartTimes: new WeakMap(),
  };

  // Console capture
  page.on("console", (msg) => {
    pushLog(entry.consoleLogs, {
      level: msg.type(),
      text: msg.text(),
      timestamp: Date.now(),
    });
  });

  // Network capture
  page.on("request", (req) => {
    entry.requestStartTimes.set(req, Date.now());
  });

  page.on("requestfinished", async (req) => {
    const startTime = entry.requestStartTimes.get(req);
    const resp = await req.response();
    pushLog(entry.networkLogs, {
      url: req.url(),
      method: req.method(),
      status: resp?.status() ?? null,
      duration: startTime ? Date.now() - startTime : 0,
      failed: false,
    });
  });

  page.on("requestfailed", (req) => {
    const startTime = entry.requestStartTimes.get(req);
    pushLog(entry.networkLogs, {
      url: req.url(),
      method: req.method(),
      status: null,
      duration: startTime ? Date.now() - startTime : 0,
      failed: true,
      error: req.failure()?.errorText ?? "unknown",
    });
  });

  // Clean up on unexpected page close
  page.on("close", () => {
    pages.delete(name);
  });

  pages.set(name, entry);
  return entry;
}

async function getOrCreatePage(
  name: string,
  viewport?: { width: number; height: number }
): Promise<{ entry: PageEntry; created: boolean }> {
  const existing = pages.get(name);
  if (existing) {
    try {
      await existing.page.evaluate(() => true);
      if (viewport) {
        await existing.page.setViewportSize(viewport);
      }
      return { entry: existing, created: false };
    } catch {
      pages.delete(name);
    }
  }
  const entry = await createPage(name, viewport);
  return { entry, created: true };
}

async function closePage(name: string): Promise<boolean> {
  const entry = pages.get(name);
  if (!entry) return false;
  pages.delete(name);
  try {
    await entry.page.close();
  } catch {
    // Already closed
  }
  return true;
}

async function closeAllPages(): Promise<void> {
  const names = [...pages.keys()];
  for (const name of names) {
    await closePage(name);
  }
}

// --- HTTP Sidecar ---
function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

function json(res: http.ServerResponse, data: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function err(res: http.ServerResponse, message: string, status = 400): void {
  json(res, { error: message }, status);
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  contextId: string
): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const method = req.method ?? "GET";
  const pathname = url.pathname;

  try {
    // POST /page -- get or create named page
    if (method === "POST" && pathname === "/page") {
      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return err(res, "Invalid JSON in request body");
      }
      const name = (body as any).name;
      if (!name || typeof name !== "string") {
        return err(res, "Missing required field: name");
      }
      const viewport = (body as any).viewport;
      const { entry, created } = await getOrCreatePage(name, viewport);
      return json(res, {
        targetId: entry.targetId,
        url: entry.page.url(),
        created,
      });
    }

    // GET /pages -- list all named pages
    if (method === "GET" && pathname === "/pages") {
      return json(res, { pages: [...pages.keys()] });
    }

    // DELETE /page/:name -- close named page
    if (method === "DELETE" && pathname.startsWith("/page/")) {
      const name = decodeURIComponent(pathname.slice("/page/".length));
      if (!name) return err(res, "Missing page name");
      const closed = await closePage(name);
      if (!closed) return err(res, `Page "${name}" not found`, 404);
      return json(res, { ok: true });
    }

    // DELETE /pages -- close all pages
    if (method === "DELETE" && pathname === "/pages") {
      await closeAllPages();
      return json(res, { ok: true });
    }

    // GET /console/:name -- console logs for named page
    if (method === "GET" && pathname.startsWith("/console/")) {
      const name = decodeURIComponent(pathname.slice("/console/".length));
      const entry = pages.get(name);
      if (!entry) return err(res, `Page "${name}" not found`, 404);
      return json(res, { logs: entry.consoleLogs });
    }

    // GET /network/:name -- network logs for named page
    if (method === "GET" && pathname.startsWith("/network/")) {
      const name = decodeURIComponent(pathname.slice("/network/".length));
      const entry = pages.get(name);
      if (!entry) return err(res, `Page "${name}" not found`, 404);
      const failedOnly = url.searchParams.get("failedOnly") === "true";
      const logs = failedOnly
        ? entry.networkLogs.filter((l) => l.failed)
        : entry.networkLogs;
      return json(res, { requests: logs });
    }

    // POST /shutdown -- graceful shutdown
    if (method === "POST" && pathname === "/shutdown") {
      json(res, { ok: true });
      setImmediate(async () => {
        await closeAllPages();
        try {
          await context.close();
        } catch {
          // Best effort
        }
        deleteStateFile(contextId);
        process.exit(0);
      });
      return;
    }

    err(res, "Not found", 404);
  } catch (e) {
    err(res, e instanceof Error ? e.message : String(e), 500);
  }
}

function startHttpServer(contextId: string): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      handleRequest(req, res, contextId).catch((e) => {
        err(res, e instanceof Error ? e.message : String(e), 500);
      });
    });

    server.listen(0, "127.0.0.1", () => {
      resolve(server);
    });
    server.on("error", reject);
  });
}

// --- Main ---
async function main(): Promise<void> {
  const { contextId, headless } = parseArgs();

  fs.mkdirSync(BASE_DIR, { recursive: true });

  checkOrphan(contextId);

  console.log(`Launching browser for context "${contextId}"...`);
  const { ctx, cdpEndpoint } = await launchBrowser(contextId, headless);
  context = ctx;

  try {
    const defaultPages = context.pages();
    for (const p of defaultPages) {
      await p.close();
    }

    const httpServer = await startHttpServer(contextId);
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to get HTTP server address");
    }
    const httpPort = addr.port;

    writeStateFile(contextId, {
      cdpEndpoint,
      httpPort,
      pid: process.pid,
      timestamp: Date.now(),
    });

    const cleanup = () => {
      try {
        context.close();
      } catch {
        // Best effort
      }
      deleteStateFile(contextId);
      process.exit(0);
    };
    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);

    console.log(
      `Ready. Context: ${contextId}, HTTP: 127.0.0.1:${httpPort}, CDP: ${cdpEndpoint}`
    );
  } catch (e) {
    try {
      await context.close();
    } catch {
      // Best effort
    }
    throw e;
  }
}

main().catch((e) => {
  console.error("Server failed to start:", e);
  process.exit(1);
});
