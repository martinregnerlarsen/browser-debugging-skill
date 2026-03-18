---
name: browser-debugging
description: Use when frontend issues are hard to diagnose from code alone -- visual glitches, DOM state mysteries, flaky test debugging, layout problems, or when you need to see what the user sees
---

# Browser Debugging

Remote-control a Chromium browser to gather evidence from a running frontend. Navigate pages, inspect DOM via ARIA snapshots, capture console/network logs, take screenshots, and dispatch a vision subagent for visual analysis.

**Complements:** Use with superpowers:systematic-debugging (provides investigation methodology -- this skill provides the browser evidence-gathering tool). Also pairs with superpowers:test-driven-development (debug failing tests before writing fixes) and superpowers:verification-before-completion (use browser evidence to verify visual fixes before claiming done).

## Prerequisites

Run once per machine:
```bash
~/.config/opencode/skills/browser-debugging/setup.sh
```

## Quick Reference

```bash
SKILL_DIR=~/.config/opencode/skills/browser-debugging
CONTEXT=<context-id>  # alphanumeric + hyphens, required

# Start server (background)
cd "$SKILL_DIR" && npx tsx server.ts --context $CONTEXT &

# Run a script
cat > "$SKILL_DIR/_script.ts" <<'SCRIPT'
import { connect } from "./client.ts";
const client = await connect({ context: "<context-id>" });
const page = await client.page("main");
await page.goto("http://localhost:3000");
const snap = await page.locator("body").ariaSnapshot();
console.log(snap);
await client.disconnect();
SCRIPT
cd "$SKILL_DIR" && npx tsx _script.ts

# Stop server
cat > "$SKILL_DIR/_script.ts" <<'SCRIPT'
import { connect } from "./client.ts";
const client = await connect({ context: "<context-id>" });
await client.shutdown();
SCRIPT
cd "$SKILL_DIR" && npx tsx _script.ts
```

## Context IDs

Every invocation needs a context ID. No defaults. Use descriptive names:
- `debug-modal-bug` -- investigating a specific issue
- `visual-review` -- doing a visual check pass
- `flaky-test-42` -- debugging a specific test

Context IDs isolate: separate browser, separate state file, separate screenshots. Multiple contexts can run simultaneously.

All runtime artifacts (state files, user data, screenshots) live under `$TMPDIR/browser-debug/`, never in your project directory.

## The Debugging Loop

1. **Identify** what to investigate (error, failing test, user report)
2. **Launch** browser, navigate to the relevant page
3. **Gather evidence:**
   - `page.locator("body").ariaSnapshot()` -- DOM structure (cheap, fast)
   - `client.consoleLogs("name")` -- console errors/warnings
   - `client.networkLogs("name", { failedOnly: true })` -- failed requests
   - `page.screenshot()` + vision subagent -- visual issues only
4. **Analyze** findings
5. **Repeat** from 3 or **diagnose** and close browser

### Entry Patterns

**Flaky/failing test:** Read the test, manually reproduce its steps in the browser, inspect DOM at failure point. Check console for errors the test doesn't surface.

**Visual verification:** Navigate, set viewport (desktop + mobile), screenshot + vision subagent. Compare viewports for responsive issues.

**User-reported bug:** Follow reported steps, capture console + network at each step, screenshot at the bug point.

## Client API

```typescript
import { connect } from "./client.ts";

const client = await connect({ context: "my-context" });

// Pages (returns real Playwright Page objects)
const page = await client.page("name");                         // get or create
const page = await client.page("name", {                       // with viewport
  viewport: { width: 375, height: 812 }
});
const names = await client.list();                              // list page names
await client.close("name");                                     // close one
await client.closeAll();                                        // close all

// Debugging data (server-captured, persists across disconnects)
const logs = await client.consoleLogs("name");
const reqs = await client.networkLogs("name");
const failed = await client.networkLogs("name", { failedOnly: true });

// Lifecycle
const dir = client.screenshotDir();                             // screenshot path
await client.disconnect();                                      // close CDP (pages live)
await client.shutdown();                                        // stop server
```

The `page` object is a **real Playwright Page** -- use the full Playwright API:
```typescript
await page.goto("http://localhost:3000");
await page.getByRole("button", { name: "Save" }).click();
await page.getByLabel("Email").fill("test@example.com");
await page.screenshot({ path: `${client.screenshotDir()}/shot.png` });
const snap = await page.locator("body").ariaSnapshot();
await page.setViewportSize({ width: 768, height: 1024 });
```

## ARIA Snapshots Over HTML

Always prefer `page.locator("body").ariaSnapshot()` over `page.content()`. ARIA snapshots are:
- **Token-efficient:** YAML tree vs. full HTML
- **Semantic:** Shows roles, names, states -- what the user perceives
- **Stable:** Not affected by implementation details (class names, wrapper divs)

Use ARIA snapshots for structural questions. Use vision subagent only for visual questions (color, layout, alignment).

## Vision Subagent

For visual questions only. See `references/vision-agent.md` for setup and dispatch.

```
Task tool:
  subagent_type: "vision"
  description: "Analyze dark mode screenshot"
  prompt: |
    Analyze the screenshot at: <path>/dark-mode.png

    Goal: Does dark mode apply correctly? Check:
    - Dark background (~#2e3440), light text (~#eceff4)
    - No light-mode remnants
```

**When to use vision vs. ARIA:**

| Question | Tool |
|----------|------|
| Is element present? | ARIA snapshot |
| What does button say? | ARIA / getByRole |
| Does layout look broken? | Vision |
| Is contrast OK? | Vision |
| Does dark mode work? | Vision |

## Mobile Debugging

See `references/device-presets.md` for viewport sizes.

```typescript
// iPhone 14
await page.setViewportSize({ width: 390, height: 844 });
// iPad Air portrait
await page.setViewportSize({ width: 820, height: 1180 });
```

## Screenshots

Save to `client.screenshotDir()` with descriptive names:
```typescript
await page.screenshot({ path: `${client.screenshotDir()}/modal-open.png` });
await page.screenshot({ path: `${client.screenshotDir()}/dark-mobile.png`, fullPage: true });
```

## CDP Fidelity Limitations

`connectOverCDP()` is lower fidelity than `connect()`. These Playwright features may NOT work:
- Tracing (`context.tracing`)
- HAR recording (`context.routeFromHAR()`)
- Route interception (`page.route()`)
- Video recording

Core features (navigation, screenshots, ARIA snapshots, evaluate, console/network capture) work fine.

## Common Mistakes

| Mistake | Fix |
|---------|-----|
| Forgetting `--context` | Required. No defaults. Server refuses to start without it. |
| Using `page.content()` for structure | Use `page.locator("body").ariaSnapshot()` instead. |
| Vision for structural questions | ARIA snapshots are cheaper and more precise. |
| Screenshots named `screenshot1.png` | Use descriptive names: `modal-open.png`, `dark-mobile.png`. |
| Running scripts from project dir | Scripts must run from the skill directory (`cd $SKILL_DIR`). |
| Using Bun instead of Node | Bun has a WebSocket bug with CDP. Use `npx tsx`. |
| Not disconnecting client | Always `await client.disconnect()` at end of script. |
| Trying `page.route()` over CDP | Route interception doesn't work over CDP. Use network logs instead. |
