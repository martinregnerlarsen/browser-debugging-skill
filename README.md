# Browser Debugging Skill

An [OpenCode](https://opencode.ai) skill that remote-controls a Chromium browser to gather evidence from a running frontend. Navigate pages, inspect DOM via ARIA snapshots, capture console/network logs, take screenshots, and dispatch a vision subagent for visual analysis.

Useful for diagnosing visual glitches, DOM state mysteries, flaky test debugging, layout problems, or any situation where you need to see what the user sees.

## Prerequisites

- Node.js 18+
- [OpenCode](https://opencode.ai)

## Installation

1. Clone this repository into your OpenCode skills directory:

   ```bash
   git clone <repo-url> ~/.config/opencode/skills/browser-debugging
   ```

2. Run the setup script once:

   ```bash
   ~/.config/opencode/skills/browser-debugging/setup.sh
   ```

   This installs npm dependencies, downloads Chromium via Playwright, and creates the runtime directory.

3. Optionally, configure the [vision subagent](references/vision-agent.md) for visual analysis capabilities.

## Usage

Once installed, OpenCode will automatically invoke this skill when debugging frontend issues. See `SKILL.md` for the full API reference and debugging workflows.

## License

[MIT](LICENSE)
