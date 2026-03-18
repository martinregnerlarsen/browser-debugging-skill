# Vision Subagent

Guide for dispatching a vision-capable subagent to analyze screenshots.

## When to Use

Use the vision subagent for questions about visual appearance that ARIA snapshots and DOM queries can't answer:
- Layout issues (overlapping, misalignment, overflow)
- Color/theme verification (dark mode, contrast, palette compliance)
- Visual regressions (does it look like before?)
- Design comparison (does it match the mockup?)

Do NOT use vision for structural questions -- use ARIA snapshots instead (cheaper, faster, more precise).

## OpenCode Agent Configuration

The vision subagent requires a custom OpenCode agent. Create `~/.config/opencode/agents/vision.md`:

```yaml
---
description: "Vision-capable subagent for analyzing screenshots and images"
mode: subagent
model: anthropic/claude-sonnet-4-20250514
tools:
  read: true
  write: false
  edit: false
  bash: false
temperature: 0
---
```

```
You are a visual analysis assistant. You analyze screenshots and images to answer specific questions about visual appearance.

When given a screenshot path, use the Read tool to load the image, then answer the question precisely.

Rules:
- Answer ONLY the specific question asked
- Be thorough on what was requested, concise on everything else
- If the requested information is not visible in the image, say so clearly
- Describe what you see factually -- do not speculate about code or implementation
```

The model must support image inputs. Recommended: Claude claude-sonnet-4-20250514+ (has vision), GPT-4o, or Gemini Pro Vision. Adjust the `model` field for your provider.

**Provider fallback:** If your provider doesn't support vision (e.g., local models via Ollama), the vision subagent won't work. In that case, rely on ARIA snapshots for DOM structure and manual inspection of screenshots outside the agent. You can still take screenshots with `page.screenshot()` and open them in a browser or image viewer yourself.

## Dispatch Pattern

From your debug script or directly in the agent conversation:

```
Task tool invocation:
  subagent_type: "vision"
  description: "Analyze screenshot for <specific thing>"
  prompt: |
    Analyze the screenshot at: $TMPDIR/browser-debug/<context-id>/dark-mode.png

    Goal: Does dark mode apply correctly? Check that:
    - Background is dark (approximately #2e3440)
    - Text is light (approximately #eceff4)
    - No elements retain light-mode white backgrounds
    - Buttons and inputs have dark-themed borders

    Provide ONLY the analysis matching this goal.
```

## Prompt Guidelines

**Good goals (specific, answerable):**
- "Is the modal overlay covering the full viewport width, or is there a gap on the right side?"
- "Check that the navigation bar has a dark background (#2e3440) and light text (#eceff4)."
- "Compare these two screenshots: has the sidebar width changed?"

**Bad goals (too vague):**
- "Does this look right?"
- "Check the page for issues."
- "Analyze this screenshot."
