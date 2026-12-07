# Entomatical

Entomatical brings coding-agent tasks into a board in VS Code. Give each task its own Git worktree, follow its session, and review the work before bringing it back into your project.

[Download Entomatical for Linux or Windows](https://github.com/r-spring/entomatical-public/releases/latest) · [Getting started](https://github.com/r-spring/entomatical-public/blob/main/docs/getting-started.md)

Entomatical was previously called AgentBoard. Its settings and data folders used the `agentboard` identifier before the November 2026 rename.

Connect Claude Code, Codex, Grok or Antigravity. Keep a small fix on one card, split a larger job into subtasks, or approve a coordinated run with a defined scope and limits. The board keeps the task, session status and review controls together while you work.

[Release notes for 0.10.0](https://github.com/r-spring/entomatical-public/releases/tag/v0.10.0)

## From prompt to reviewed change

- **A board laid out your way.** Choose one of four looks under Settings › Entomatical › Themes: **Lanes** (the default, a lane per status), **Inbox** (one list beside the open card), **Focus** (the card that waits on you fills the board) or **Table** (one row per card). Every look puts the cards that need you first, shows each card as a short summary, and opens one card at a time with all its controls. In the side bar each look switches to a narrow layout.
- **Separate working copies.** Starting a board task creates or reuses its branch and worktree. Subtasks branch from their parent, so related work can build on the same starting point.
- **Sessions you can follow.** Open a card's editor session or terminal to continue the conversation, stop work, or see which card needs input. Session and resume behavior varies by provider.
- **Provider choice and usage-limit protection.** Choose a connected provider and its available model and effort options. Entomatical uses the provider's CLI and your sign-in, tracks usage windows, and locks out accounts or models that hit a real usage limit so exhausted choices stay greyed out and automatic selection skips them.
- **A review step and optional GitHub/context links.** Read the reply, inspect changes in source control and examine any configured checks. Review means the session's turn ended; you decide whether the result meets the task. Optionally link tasks to GitHub issues (via `gh` CLI, with previewed Pull Request creation from Review/Done cards), Asana tasks, or Obsidian notes.
- **Coordination when you need it.** Run saved assignments with dependencies and checks, or enable delegation on a card and approve its plan and limits. Optional review roles and watchers support larger runs.
- **Optional dictation.** Draft prompts with local Whisper or Parakeet, or select a cloud speech service with your own API key.

## Before you start

You need a compatible desktop editor (VS Code 1.140 or later), Git, Node.js 18 or newer available on the editor's PATH, and a trusted local Git repository with an initial commit. Entomatical is developed on Windows 11 with VS Code and Linux with VSCodium; individual provider and platform paths have different verification coverage. macOS support is not established.

### Required workspace setup

Entomatical runs only in a window that meets all three of these. Without them the board lists what is missing and runs no card, no hooks and no 15-minute usage check, and it leaves the side bars and the workspace's settings alone. Such a window still does what the extension does at every start: it checks the sign-in of each Claude and Codex account once (this starts the `claude` and `codex` programs, for the account shown in the status bar), asks `node --version` and `codex --version`, places its wrapper and relays in the `.entomatical` folder of your home folder and points the Codex and Grok settings at them, and offers F8 dictation into a terminal. In your user settings it also carries old speech settings forward, adds the F8 entry once and turns off `chatgpt.openOnStartup` (see [Uninstalling](#uninstalling)).

1. **A folder is open.** Open your project folder (**File → Open Folder…** or **File → Add Folder to Workspace…**).
2. **That folder is a git repository's top folder.** Run `git init` in it (and make a first commit) if it is not one yet. A folder inside a larger repository is not enough: open the repository's top folder.
3. **The window is saved as a workspace.** Run **File → Save Workspace As…** and keep the `.code-workspace` file. Open your project through that file from then on.

The board keeps each card's worktree in `.entomatical/wt/<card>` and gives its session `.entomatical/tmp/<card>` as `TMP`, `TEMP` and `TMPDIR`. Helper working folders, dictation and acceptance checks also use the workspace's git-ignored `.entomatical/tmp/`. Finishing or deleting a card removes its temporary folder when it is no longer in use.

The Claude panel wrapper writes `entomatical-wrapper.log` in its process's temporary directory (`os.tmpdir()`) and rotates it to `entomatical-wrapper.log.1`. That directory can be the system temp folder even with a board open. Wrapper updates and usage-cache updates stage temporary copies beside their destination files, normally under `~/.entomatical/`.

Without an active board, dictation and Parakeet jobs use the process's temporary directory. A helper tries that directory, then `~/.entomatical/helper-cwd/`, for a working folder outside Git. If neither qualifies, it uses the process's temporary directory. Repository test runs normally use the workspace temp area. Outside a repository they can use the system temp folder.

Install and sign into the coding-provider CLI you plan to use separately. Claude panel mode also needs the Claude Code editor extension; Codex editor mode needs the Codex editor extension. Terminal modes are available. Installing Entomatical does not install provider CLIs, supply accounts or include model usage. Provider access, charges, limits and compliance with provider terms remain your responsibility.

## Install and try one task

Download the Linux x64 or Windows x64 VSIX for your editor. Each release includes a `SHA256SUMS` file for verifying your download. [GitHub Releases](https://github.com/r-spring/entomatical-public/releases)

1. If you are installing locally, choose the VSIX for your operating system, run **Extensions: Install from VSIX…**, select the archive, and reload when prompted. See the official [VSIX installation instructions](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#_install-from-a-vsix).
2. Open your project's saved workspace (see [Required workspace setup](#required-workspace-setup)) and the **Entomatical** activity-bar view. The usage button at the top of the board opens **Accounts**, where you can check or add your signed-in provider accounts. **Entomatical: Open Board in Editor Tab** gives the board more room.
3. Select **New task**, write a small, specific prompt, pick your account, and select **Add task**. New cards start automatically by default; set `entomatical.autoStart` to `false` to queue them instead. Leave prompt helpers and orchestration off for your first task; these can add model calls.
4. Approve any required provider hook or repository trust request, then follow the card through **Running**, **Needs you** and **Review**. Click the card to open it, and open its session to answer a question or continue the work.
5. Inspect the changes and check results. **Merge** integrates committed work locally. **Finish** presents a plan that can commit, integrate, **push to the configured upstream**, and remove the worktree. Review that plan before confirming. **Mark done** changes status without integrating the branch.

Detailed controls, provider setup, settings and troubleshooting are in the [user guide](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md). Build and package instructions are in the [development guide](https://github.com/r-spring/entomatical-public/blob/main/docs/development.md).

## Speak a draft

Choose a provider in the extension's speech settings: the gear in the board's title bar or **Settings** on the board opens Entomatical's settings, and a **Dictate** click in the new task composer before speech is set up opens them at Speech. Local Whisper and Local Parakeet need separately installed executables and compatible models. Whisper and Parakeet show text while you speak; Parakeet transcribes the recording so far about every second, locally, and the final transcript replaces it after Stop or silence. Linux microphone recording also needs `arecord` from `alsa-utils`.

To dictate into a VS Code terminal, focus it and press **F8**, or run **Entomatical: Dictate into Terminal**. Press F8 again to stop. It uses the same speech settings and inserts the transcript into the original terminal without pressing Enter; review the text before sending it.

OpenAI, Groq and Deepgram speech use an explicit speech API key saved through **Entomatical: Set Speech API Key**. Audio is uploaded to the selected cloud service after recording stops. Coding-provider sign-in does not supply this key. A failed transcription does not silently switch providers. Text you later submit to a coding agent follows that agent's normal data handling, including text transcribed locally.

## Uninstalling

Entomatical points three settings of other extensions at small programs in the `.entomatical` folder of your home folder: `claudeCode.claudeProcessWrapper` (Claude Code), `chatgpt.cliExecutable` (Codex) and `grok.cliPath` (Grok, on Linux). Before you uninstall, run **Entomatical: Put Claude Code, Codex and Grok Settings Back**: it writes back what those settings held before and keeps Entomatical from setting them again. If you use several VS Code profiles, run it in each one. Then uninstall the extension.

If Entomatical is already uninstalled, open your user settings (**Preferences: Open User Settings (JSON)**) and remove each of those three settings whose value points into the `.entomatical` folder of your home folder.

Entomatical also changes these, which that command does not put back:

- **The F8 shortcut.** Once per profile it adds `entomatical.dictateTerminal` to `terminal.integrated.commandsToSkipShell` in your user settings, so F8 reaches Entomatical while a terminal has focus. To undo, remove that entry from the list. Entomatical does not add it again in that profile, and it also leaves the list alone when it holds `-entomatical.dictateTerminal`.
- **Codex's side bar at startup.** While `entomatical.quietStartup` is on (the default), it sets `chatgpt.openOnStartup` to `false` in your user settings where it was `true`, and in a window with a board also in that workspace's settings. To undo, set `entomatical.quietStartup` to `false` first, then set `chatgpt.openOnStartup` back to `true` or remove the line.
- **The `.entomatical` folder in your home folder.** It holds, among other files, the wrapper and relays, the usage readings (`usage/`) and, in `ledger/`, the file that names the one window running the 15-minute usage check (builds before 4 December 2026 also kept a call ledger of token counts there). Delete the folder after uninstalling, once none of the three settings above points into it: a Claude Code, Codex or Grok panel that still names a file there cannot start.

## Status and support

Entomatical is under active development. Local builds and automated checks do not establish acceptance in every native editor, provider or speech configuration. Provider CLI changes can affect hooks, session discovery, usage readings and editor integration. The user guide records known limits, including provider-specific resume behavior and the optional experimental Codex panel bridge.

Report bugs and feature requests in [GitHub Issues](https://github.com/r-spring/entomatical-public/issues). Include the extension, editor and CLI versions, operating system, chosen session mode and steps to reproduce; remove credentials, prompts and private project details from shared logs. For suspected vulnerabilities, follow the [security policy](https://github.com/r-spring/entomatical-public/blob/main/SECURITY.md).

Source and documentation: [r-spring/entomatical-public](https://github.com/r-spring/entomatical-public). See the [changelog](https://github.com/r-spring/entomatical-public/blob/main/CHANGELOG.md) for changes and [contributing guide](https://github.com/r-spring/entomatical-public/blob/main/CONTRIBUTING.md) for development contributions.

Entomatical is licensed under the GNU General Public License, version 3. See [LICENSE](https://github.com/r-spring/entomatical-public/blob/main/LICENSE) for the terms and [THIRD_PARTY_NOTICES.md](https://github.com/r-spring/entomatical-public/blob/main/THIRD_PARTY_NOTICES.md) for component attribution and licenses.
