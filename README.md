# Entomatical

**Run coding agents in isolated Git worktrees.** Entomatical brings Claude Code, Codex, Grok, and Antigravity tasks into one dark-theme VS Code or VSCodium board, keeping sessions, quotas, and diff reviews together.

![Entomatical Lanes board with Needs you, Review, Running, and Queued columns](https://raw.githubusercontent.com/r-spring/entomatical-public/main/docs/img/entomatical-lanes.png)

## Get started

1. Open a folder at the top of a local Git repository (with an initial commit), save the window as a `.code-workspace` file (**File → Save Workspace As…**), and ensure Node.js 18+ and your signed-in provider CLIs are on `PATH`.
2. Open **Entomatical** in the activity bar, or run **Entomatical: Open Board in Editor Tab** for a dedicated window.
3. Select **New task**, choose a provider and account, and create the card. Entomatical checks out an isolated branch and worktree, surfaces prompts under **Needs you**, and lets you inspect diffs and **Merge**, **Finish**, or **Create PR** from **Review**.

Entomatical officially supports Windows 11 with VS Code and Linux with VSCodium (`1.140` or newer). macOS support is not established. It uses your own provider CLI sign-ins and includes no model usage. [Getting started](https://github.com/r-spring/entomatical-public/blob/main/docs/getting-started.md) · [User guide](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md)

## Four looks and five color presets

Switch layouts anytime from **Theme** or `entomatical.theme`: **Lanes** (status columns with folded Done), **Inbox** (grouped list beside the open card), **Focus** (the waiting card fills the board), or **Table** (one row per card). Narrow sidebar views adapt automatically.

Apply any of five F178 color presets (**Follow VS Code**, **Vivid**, **Soft**, **Color-blind safe**, **Monochrome**), adjust density and scale, or customize individual status stripes and provider bars. See the screenshot gallery at [https://entomati.ca/#looks](https://entomati.ca/#looks).

![Open card drawer showing Resume, Resume with Bypass, and Finish actions](https://raw.githubusercontent.com/r-spring/entomatical-public/main/docs/img/entomatical-card.png)

## Board themes

Open VS Code **Settings → Customize board · Appearance → Edit board themes**, or pick **Edit board themes** from the board’s **Theme** menu. The editor starts from the active appearance. Changes preview on that board while you work. **Save theme** saves and activates a named theme across the sidebar and editor tab, including when you reopen them. Pick a saved theme and choose **Use theme** to activate it, or choose **Duplicate theme** to save a separate copy. **Cancel preview** returns the board to its active theme. **Restore default theme** brings back the original VS Code appearance and existing appearance settings. Your saved themes stay in the picker.

Choose **Import theme** to open a JSON file as a preview. Save it to add it to your library. If validation fails, the editor reports the field and keeps your current theme. **Export theme** writes the appearance in the editor as a JSON file. VS Code and VSCodium associate files named `*.entomatical-theme.json` with the extension’s bundled schema at `media/board/theme.schema.json`. The schema lists every property, allowed value and range.

An agent can write a theme directly. Put the format version, display name and appearance properties in a UTF-8 JSON file of up to 64 KiB. Colors use six hex digits with an optional two-digit alpha channel. Font stacks can include a generic fallback such as `system-ui` or `monospace`. Omitted properties use the built-in board and active VS Code theme defaults. High-contrast modes use the editor’s colors and outlines. The file contains only appearance data and can move between machines as-is.

```json
{
  "version": 1,
  "name": "Harbour at night",
  "properties": {
    "boardBackground": "#121B24",
    "columnBackground": "#192632",
    "cardBackground": "#233342",
    "text": "#E9F1F8",
    "titleText": "#FFFFFF",
    "mutedText": "#BACBDA",
    "accent": "#8DD9F0",
    "accentText": "#14212B",
    "border": "#527189",
    "fontFamily": "system-ui, sans-serif",
    "density": "comfortable",
    "cornerRadius": 8
  }
}
```

## Quotas, plans, and dictation

- **Usage-limit lockout:** Tracks 5-hour and weekly usage windows across Claude Code, Codex, Grok, and Antigravity. Accounts at 100% lock out and grey out automatically, falling back to another account or queuing until reset.
- **Orchestration and context links:** Run saved `workflows/*.plan.json` assignments or allow capped delegation on a card. Optionally link tasks to GitHub issues and Pull Requests (via `gh`), Asana tasks, or Obsidian notes.
- **Dictation and prompt cleanup:** Press **F8** in a terminal or use the composer mic with local Whisper or Parakeet, or configure your own OpenAI, Groq, or Deepgram API key. Use **Refine draft** to clean up spoken drafts before starting.

![Accounts popover with 5-hour and weekly quota meters across four providers](https://raw.githubusercontent.com/r-spring/entomatical-public/main/docs/img/entomatical-accounts.png)

## Local data and uninstalling

Worktrees live under `.entomatical/wt/<card>` and temporary folders under `.entomatical/tmp/<card>`, while wrappers, relays, and usage caches stay under `~/.entomatical/`. Before uninstalling, run **Entomatical: Put Claude Code, Codex and Grok Settings Back** so `claudeCode.claudeProcessWrapper`, `chatgpt.cliExecutable`, and `grok.cliPath` are restored. See the [user guide](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md) for `F8` keybinding, `chatgpt.openOnStartup`, and cleanup details.

Entomatical was previously called AgentBoard. Its settings and data folders used the `agentboard` identifier before the November 2026 rename.

## Support Entomatical

Entomatical is free, open-source software (GNU GPL v3) built by one person. [Sponsoring on GitHub](https://github.com/sponsors/r-spring) helps cover provider subscriptions and cross-platform testing.

Also from the same maker: [Wyarden 3D Monitor](https://wyarden.com), which draws live Claude Code, Codex, Grok, Antigravity, and Gemini CLI sessions as a 3D scene across your open editor windows.

[https://entomati.ca/](https://entomati.ca/) · [Source and releases](https://github.com/r-spring/entomatical-public) · [User guide](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md) · [Issues](https://github.com/r-spring/entomatical-public/issues) · [GitHub Sponsors](https://github.com/sponsors/r-spring) · [LICENSE](https://github.com/r-spring/entomatical-public/blob/main/LICENSE) · [THIRD_PARTY_NOTICES.md](https://github.com/r-spring/entomatical-public/blob/main/THIRD_PARTY_NOTICES.md)
