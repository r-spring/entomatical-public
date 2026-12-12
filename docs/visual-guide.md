# Entomatical in VS Code and VSCodium

**Click a card** to see the details. **Click Focus** to return to its tab, panel or terminal.

Entomatical 0.13.3 · Screenshots use sample tasks in Code OSS.

## Set up your editor

### 1. Open a project

Install **Entomatical** from Extensions. Have Git, Node.js 18+ and a signed-in agent CLI ready. Open the project’s top folder and click **Entomatical** in the Activity Bar.

If prompted, choose **Local → Set up** to prepare a local Git workspace. The window reopens.

<img src="../site/assets/guide/workspace.png" width="455" alt="The workspace prompt with Local selected and Set up below it.">

### 2. Give the board more room

Keep the board in the sidebar beside your code, or press **Ctrl+Shift+P** and run **Entomatical: Open Board in Editor Tab**.

Both views show the same tasks. Look for orange **Needs you** cards and green **Review** cards.

<img src="../site/assets/guide/board.png" width="540" alt="Entomatical in a Code OSS editor tab with the Activity Bar on the left and task columns across the editor.">

### 3. Connect an account

Click a provider meter or **Accounts**. Choose **Add account**, select Claude, Codex, Grok or Antigravity, then follow the sign-in prompts.

Check the usage bars before starting a big job. Expand **Manage login** to sign in again, log out or remove an eligible account.

<img src="../site/assets/guide/accounts.png" width="320" alt="Claude and Codex usage bars, Manage login expanded and Add account at the bottom.">

## Start a task

### 4. Describe the change

Select **+ Task** or **New task**. Name the file and the result you want. Use **Attach** for a screenshot or link a GitHub issue, Asana task or Obsidian note.

Choose an account, model, effort and permissions. Use **Refine draft → Apply proposal** to tidy a rough request, then edit it before sending.

<img src="../site/assets/guide/request.png" width="540" alt="The task form asks for a Quick start section in README.md and shows Attach, Dictate, prompt helpers and launch options.">

### 5. Choose where it opens

Where available, choose **Panel** or **Terminal** beside **Add task**. To type inside the card, turn on **Card terminal**. Press **Ctrl+Enter** to submit.

Most tasks start automatically. If the card says **Not started**, click **Start**. Each new task gets a separate Git working copy.

<img src="../site/assets/guide/start.png" width="410" alt="The queued Quick start card with Start and the Terminal choice beside it.">

## Move between a card and its session

### 6. Click the card for details

Click the **card title or body**. In Lanes, a drawer opens on the right. In the sidebar, the full card fills the board. Selecting a card can also bring its session forward.

Read **Latest reply**, expand **Prompts**, or check **Activity** for files and tools used. Choose **Close** or **Board** to return.

<img src="../site/assets/guide/details.png" width="540" alt="The Quick start card expanded on the right, with the agent’s question, prompts and terminal visible.">

### 7. Click Focus to return to work

Click **Focus** or **Focus terminal** on the card. Entomatical brings forward the tab, provider panel or terminal where that task is running.

Here, **Focus** reveals the **Quick start** terminal below the board. The agent is waiting for an answer.

<img src="../site/assets/guide/focus-terminal.png" width="540" alt="The orange Quick start card and the matching integrated Terminal panel asking which command to use.">

### 8. Reply in the original tab

If the session is in an editor tab, **Focus** selects that tab. The board can stay open beside it.

Type your answer in the session and press **Enter**. Here the reply is “Use npm run dev.” The card updates as the agent continues.

<img src="../site/assets/guide/tab.png" width="530" alt="The sidebar card beside its active Quick start editor tab, with an answer typed at the prompt.">

### 9. Work inside the card

With **Card terminal** on, open the card and choose **Focus terminal**. Type directly below the agent’s output. Drag the terminal edge to resize it.

For voice input, set up **Entomatical → Speech** and use **Dictate** in New task. In the editor’s integrated terminal, press **F8** to start and again to insert text. Review it before pressing Enter.

<img src="../site/assets/guide/inside.png" width="530" alt="An expanded running task with Focus terminal and an embedded terminal reporting file reads and edits.">

### 10. Pause or hand off

Use **Stop** to interrupt the session. Choose **Resume** when it’s available to continue. If the session is still open, use **Focus** for follow-ups.

To continue with a fresh session or another account, choose **Handoff & switch**. The current agent writes a handoff first.

<img src="../site/assets/guide/reply.png" width="365" alt="The expanded card shows Focus, Handoff and switch, Stop and the latest reply.">

## Review the result

### 11. Read the changes

Open a **Review** card and select **View diff** under **Review evidence**. The editor shows the changes beside the board.

Compare the edits with your request. If something’s missing, return to the session with **Focus** or **Resume** and ask for the correction.

<img src="../site/assets/guide/diff.png" width="535" alt="A review card alongside the editor’s diff with new lines highlighted in green.">

### 12. Choose how to finish

**Merge** brings committed changes into the target branch locally. **Create PR** previews a GitHub pull request when available.

**Finish** can commit, merge, push and remove the working copy. Read the confirmation before proceeding. **Mark done** only changes the card’s status.

<img src="../site/assets/guide/review.png" width="345" alt="The Quick start card showing Finish, Resume, Create PR and the README.md review evidence with View diff and Merge.">

## Manage several tasks

### 13. Split off a subtask

Right-click a card or open **… → New subtask**. Give the child one job, such as checking the example command. It branches from its parent.

Review the child’s changes and merge them into the parent before finishing the parent.

<img src="../site/assets/guide/menu.png" width="360" alt="The card menu offers Rename, Switch account, New subtask and Mark done.">

### 14. Plan a larger job

Turn on **Plan first** before adding the task. Watch the planner in its tab and answer questions on the card. Select **Run this plan now** to preview the steps.

For a saved plan, choose **New task → Run a plan…**. Check assignments and dependencies, then select **Run plan**. Follow each step on its own card.

<img src="../site/assets/guide/plan.png" width="360" alt="A three-step plan ready for preview, with Run this plan now and Plan again.">

### 15. Pick a layout

Open **Theme** from the layout icon. **Lanes** groups cards by status. **Inbox** puts a list beside the open card. **Focus** fills the board with a waiting task. **Table** gives each task one row.

Use **Edit board themes** to preview colors and spacing. Name the theme and choose **Save theme**.

<img src="../site/assets/guide/table.png" width="540" alt="Table layout with status filters, account meters and a row for each task.">

### 16. Find a card quickly

Use **Search cards** to find a title, account or provider. Open **Filters** to narrow the list to waiting, stale or pinned cards.

Use the pin on an open card to keep it at the top of its group. Press **↑** or **↓** to move, **Enter** to open and **Esc** to close.

<img src="../site/assets/guide/filters.png" width="270" alt="Filters for provider, account and state with Clear filters and keyboard shortcuts.">
