# Entomatical quick start

This walkthrough installs Entomatical 0.8.39, runs one small coding task in its own Git worktree, and brings the result back into your project.

## Before you start

Use a desktop editor compatible with VS Code 1.140 or a newer 1.x version. Git and a recent Node.js must be on the editor's PATH. Use a disposable local Git repository with an initial commit for the first run.

| Provider | What to set up first |
| --- | --- |
| Claude Code | Sign in to the Claude CLI. Install its editor extension if you want Claude panel mode. |
| Codex | Sign in to a standalone Codex CLI. Install the Codex editor extension for editor mode. |
| Grok | Sign in with the CLI profile you plan to use. Ordinary cards use the provider's terminal defaults. |
| Antigravity | Sign in to the CLI and complete interactive onboarding before starting coordinated runs. |

Entomatical uses the account you set up with the provider and that account's billing, usage limits, and approvals. [Provider setup](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md#set-up-a-provider)

## Download and install

Download **entomatical-0.8.39-win32-x64.vsix** or **entomatical-0.8.39-linux-x64.vsix** for your machine. The **SHA256SUMS** file lists the checksums for both downloads. [Release page](https://github.com/r-spring/entomatical-public/releases/tag/v0.8.39)

Compare the hash with the corresponding line in **SHA256SUMS**. On Windows:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\entomatical-0.8.39-win32-x64.vsix
```

On Linux:

```sh
grep 'entomatical-0.8.39-linux-x64.vsix$' SHA256SUMS | sha256sum -c -
```

Open the Command Palette, run **Extensions: Install from VSIX…**, select the download, and reload if prompted. For terminal installation, use the command for your editor:

```powershell
code --install-extension .\entomatical-0.8.39-win32-x64.vsix
```

```sh
codium --install-extension ./entomatical-0.8.39-linux-x64.vsix
```

For VS Code on Linux, use `code` in place of `codium`. Check **Extensions** in your active profile for **Entomatical**. [VSIX installation guide](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace#_install-from-a-vsix)

## Open your workspace

1. Open the Git repository's top folder in your editor.
2. Choose **File → Save Workspace As…** and save a `.code-workspace` file. Reopen the project through that file. In a multi-folder workspace, the first folder holds the board.
3. Review the editor's workspace trust prompt for the repository. Open **Entomatical** from the activity bar or run **Entomatical: Open Board in Editor Tab**.

If the board lists a missing requirement, start with the item it names. The board needs an open Git root, an initial commit, and a saved workspace.

## Create and follow a task

Choose a signed-in provider account. Give the card a short title such as **Document the test command**. In a disposable repository that has tests, try this prompt:

> Add one sentence near the top of README.md explaining how to run this project's tests. Use a command already documented or configured in the repository. Leave the rest of the file alone.

Add the task. Cards start automatically by default. Set `entomatical.autoStart` to `false` if you want to queue them first. **Running** means the card has an active turn. Open the session when it **Needs input**. When the card reaches **Review**, inspect the agent's reply and the diff in the card's worktree. If the work needs another pass, use **Focus** and type in the session.

## Review and integrate

1. Compare the diff against your request. Run a configured check when one is available.
2. Use **Merge** to integrate committed work locally, or choose **Finish** to see the proposed commit, integration, push, and cleanup steps. Review those steps before confirming. **Mark done** closes the card without integrating its branch.
3. Check the original checkout to confirm where the change landed. Each card's commits are made on its own branch under the workspace's Git-ignored `.entomatical/` directory. [Integration controls](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md#integration-actions)

## Troubleshoot

| Symptom | Try this |
| --- | --- |
| The workspace isn't ready | Open the Git repository's top folder. Confirm an initial commit exists, then save and reopen a `.code-workspace` file. |
| No account appears | Sign in with the provider CLI from the editor's environment. Verify the executable is on PATH and reload after changing PATH. |
| A card remains in **Needs input** | Open the session and check for a provider approval, login prompt, or interactive question. |
| A Codex editor session won't open | Verify the standalone Codex path and editor extension. Consult the Codex setup section or try terminal mode. |
| **Review** shows an incomplete change | Open the diff and the provider's reply. Use **Focus** and ask for the missing part in the session. |
| **Finish** warns about Git changes or conflicts | Read the proposed steps and reported files. Resolve the conflict before confirming integration. |

For a bug report, include the Entomatical version, editor version, OS, provider version, and session mode. Use a disposable repository and remove credentials, prompts, replies, and private paths from logs. [Troubleshooting](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md#troubleshooting) · [Open an issue](https://github.com/r-spring/entomatical-public/issues)

## Use more of the board

Use subtasks for work that builds on a parent branch. Try a saved plan when tasks depend on one another or need checks. Review the plan, permission choices, and limits before starting a coordinated run.

Dictation is optional. Local Whisper and Parakeet need local runtimes and models. Cloud speech uses its own key and sends recorded audio to the selected provider. The full guides cover provider modes, session controls, dictation, settings, and source builds. [User guide](https://github.com/r-spring/entomatical-public/blob/main/docs/user-guide.md) · [Development guide](https://github.com/r-spring/entomatical-public/blob/main/docs/development.md)
