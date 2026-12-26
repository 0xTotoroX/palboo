<div align="center">
  <img src="ui/icon.png" alt="Palboo logo" width="96" />
  <h1>Palboo</h1>
  <p><strong>Give your conversations another dimension.</strong></p>
  <p>A desktop companion for Codex, with reading tools, next steps, and tasks beside your conversation.</p>
</div>

**English** · [Simplified Chinese](README.zh-CN.md)

[Download for macOS](https://github.com/0xTotoroX/palboo/releases) · [Report an issue](https://github.com/0xTotoroX/palboo/issues)

## Features

**Git** is enabled by default and its panel starts **Unpinned**. Under **Settings → Overview**, select your main workspace or **Edge / notch** to pin Git there. Select **Unpinned** to remove the panel. Existing placement preferences and layout presets are preserved. To disable Git, turn it off under **Overview**. The legacy workbench also has a Git entry in its feature picker.

The list shows the current local chat’s repository, branch, and commit graph. Select a commit to see changed files and line counts on a separate detail page. If the repository has multiple worktrees, select the repository and branch label to see how far each is ahead or behind, then open a comparison to see the commits unique to each side. Going back restores your place in the list.

Move one workspace between the in-app overlay, chat sidebar, and desktop window. An edge or notch panel can stay open alongside it. Drag to arrange your workspace and choose matte, frosted, or liquid materials. Desktop windows can stay on top while appearing in Mission Control and moving between desktops.

Desktop windows use native macOS traffic-light controls and reuse the existing Palboo App, Dock position, and icon. Close returns the workspace to the chat; yellow minimizes it while keeping its contents; green maximizes it on the current desktop and restores its previous size on the next click. All three controls stay available, and the selected material is preserved.

| Tool                      | What it does                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Follow-up suggestions · Stepwise** | Suggest relevant follow-ups and choose directions.                                                                                      |
| **Saved prompts**         | Manage reusable prompts independently; choose fill, send, or click-to-fill/double-click-to-send.                                        |
| **Response outline**               | Follow original headings, or use a few paragraph links when headings are absent. Local parsing, with no model calls.                    |
| **Terminology**           | Explain terms in context; collect favorites and mark terms as mastered.                                                                 |
| **Task list**            | Editable Apple groups, lists, optional sections, tasks and subtasks with `Tab`/`Shift+Tab` indenting, completion strike-through motion, completed history recovery, custom groups, and Apple Reminders sync. |
| **Model switching**       | Switch Codex models, reasoning levels, and supported speeds, including Ultra Fast. Save presets.         |
| **Prompt enhancement**    | Refine a draft before sending, with the option to restore the original.                                                                 |
| **Grok Bot**              | Find your Bots and start a consultation in the current chat.                                                                            |
| **Notes & Web** | Read and edit local Markdown, preview spreadsheets and plain text files, and open saved web pages inside ChatGPT. |
| **Chat archive** | Filter Codex chats, standard ChatGPT chats, or ChatGPT Work chats by source, project, and date. Review the matches before archiving. |
| **Git** | Browse commits, inspect changed files, and compare worktrees for the current local chat. |
| **Agent delegation** | Send tasks to a local agent and follow up in the same Codex chat. Choose a local agent or Grok Bot in the Agent delegation panel. |

With **Response outline** open, pause scrolling to see the outline of the reply that takes up the most space on screen. At the bottom of the chat, Palboo favors the latest reply. Click the outline icon beside **Copy** and **Read aloud** to pin a reply while you scroll or receive new answers. Choose **Resume auto-follow** or switch chats to release the pin. Palboo builds the outline locally and leaves your draft untouched.

With model switching enabled, choose a ChatGPT model directly in the Palboo panel in the desktop app’s ordinary Chat or in the official Chat webview. Palboo confirms the selection against the active chat’s own model menu. Work and local Codex use their own model lists. The new-chat scope setting also applies to empty chats.

A right-side Side Chat has two actions beside Outline under completed replies. Hover each icon for its name:

- **Bring to original chat through this reply** (left arrow entering a vertical line): bring the selected history to the original chat, preserving its draft. Local Codex uses a native pasted-text card, and Work uses a native quotation card. If the chat cannot add a card, Palboo keeps a copy for recovery. The side panel collapses after success and the side chat is retained.
- **Create independent chat through this reply** (arrow opening out of a square): open an ordinary local Codex chat in the source project or a new cloud Work chat under the same account. On this device, Palboo shows the selected questions and answers in order above the composer. You can type your next message immediately. Local Codex receives the text as reference context when the chat is created. Work includes it with your first submission. The new chat uses its ordinary permissions.

Both actions include **the conversation from its beginning through that reply**, excluding later messages and the current draft. The original side chat and later content remain intact. The composer has no duplicate side-chat buttons. **Nothing is sent automatically**, and these actions cannot overlap with prompt optimization/restore. Text handoffs carry the visible questions and answers. Uncertain identities, incomplete history or changed ranges stop the operation and preserve the source.

Both actions are on by default. Toggle either separately under **Settings → Overview → Chat & models**.

## Installation

Requires **macOS 14+ on Apple Silicon** and the **Codex / ChatGPT desktop app**.

1. Download a DMG from [GitHub Releases](https://github.com/0xTotoroX/palboo/releases).
2. Open it and drag **Palboo** into **Applications**.
3. Open Palboo. By default, if Palboo needs to restart ChatGPT to connect, choose **Cancel** or **Quit and reopen** in the startup window. Restarting may interrupt running tasks.

The DMG contains the complete App. Everyday use needs no terminal commands, Node.js, or Rust. Optional Agents and Codex models use your existing installations and accounts.

**Manual updates:** in **General → App updates**, choose **Check for updates**, then **Update and restart**. Palboo verifies and replaces the complete App, keeps your settings, and restores the previous App if installation or startup fails. Codex stays running. Checks and downloads happen only when requested; save unfinished settings first. Development mode allows checks; switch to release mode to install.

**Local backup:** open **Backup & restore** under **General** or, in advanced mode, **System**. Choose **Export** or **Restore**. Copy between local environments appears when another environment is registered. Each environment keeps its own data directory. Preview the destination and replacement scope before applying; Palboo saves a local recovery point and can undo the last restore if its files have not changed afterward. The service reloads without restarting Codex or reloading the settings page; save unfinished edits in feature windows first. Task and terminology data are optional. Encrypted exports use a password of at least 10 characters. Restoring data pauses Reminders sync and leaves unfinished terminology jobs for manual retry. Machine folders are excluded by default. Active destinations need this backup API; older destinations must be updated or stopped first. Enable **iCloud automatic backup** to save a first copy, then check daily and save changed preferences. These copies contain settings such as switches and layouts and exclude personal content, URLs and secrets. Select a copy in **Restore from a file** to preview and confirm manually.

Backups cover Palboo preferences and optional Palboo-owned data, including terminology import originals. They do not include external note contents, chats, provider logins, environment-variable values, runtime tokens, logs or caches. Backups skip retired credentials, including when restoring older archives. Current connection/program paths, pause state and local consent remain with the destination. Local recovery points are private files in its `backups/` directory. Exported encrypted backups use the age format; keep their password separately. Settings feedback uses one fixed area, so results and errors do not shift the form.

**Startup and exit feedback:** in advanced mode, under **Features → Startup and exit feedback**, choose automatic popups, menu bar only, or hidden. Borderless notifications show real steps, per-step timing and an energy meter. They appear in the center of the usable area on ChatGPT’s display and follow its theme. Before connecting, Palboo uses the last saved ChatGPT colors or, if unavailable, the macOS appearance. The restart question still appears when progress is hidden. Clicking Palboo in the Dock brings back an already running workspace without a startup popup. Associated exit is reported complete only after the background processes have stopped; failures remain available with details. The in-settings preview uses sample steps and does not start or stop apps.

**Startup display:** under **General → Startup**, restore the last state, start collapsed, or start open. When starting open, choose the chat workspace or desktop window. The choice takes effect the next time Palboo starts; existing settings continue to restore the last state. The sidebar menu waits three seconds before closing when you move away; returning cancels the timer. Chat and desktop animate in both directions, with a short fade and scale transition when spatial motion is unavailable, instead of repeated progress messages.

The published v1.2.0 and earlier do not contain this updater. Install the first version that includes it manually once. Older releases without an installer show their notes without an install button; an App in a read-only location must be moved to a writable Applications folder first.

<details>
<summary>Compatibility and first-launch help</summary>

- Desktop windows require macOS 15+; native Liquid Glass requires macOS 26. Windows and Intel Macs are not supported.
- If macOS blocks the App, confirm you downloaded it from this repository, then choose **System Settings → Privacy & Security → Open Anyway**. Do not disable system security globally.
- The default restart policy asks first and lets you cancel. If macOS is still cleaning up the previous instance, Palboo briefly retries opening the app. The optional force-restart policy can interrupt tasks or lose unsaved work.
- All new releases, including patches, include their own complete App DMG.

</details>

## Agent delegation

When you first open **Agent delegation** in the workbench, it offers to install the plugin if needed. You can also open **Agent delegation → Install plugin** in Settings. Palboo installs one Codex plugin with the `palboo` skill, the Grok Bot MCP server and settings support. Palboo checks enabled installations at startup and installs newer bundled versions. Start a new Codex chat after installation. Features are grouped into **Chat & models**, **Reading & comprehension**, **Tasks & collaboration**, and **History**. Use the **Agent delegation** switch in **Overview** to pause both kinds of new requests. Under **Features → Agent delegation**, turn Antigravity, Grok, and Grok Bot on or off individually. The same manager is available via `palboo plugin install`, `palboo plugin update` and `palboo plugin status`.

Type `@Antigravity review this change` or select a target to insert `@Name` at the cursor. The desktop workbench can also drag tasks or delegation targets into the Codex draft. A line with one target and a task is scoped to that line, whether the name comes before, within or after the task. Put the name on its own line to delegate the following lines up to a blank line or another target. Use separate lines to assign tasks to different targets. The current chat handles tasks outside those ranges.

Local delegation requires Python 3.9+ and a signed-in ACP agent. The Grok Bot MCP uses Python 3 and connects to the local BDK provider for your Grok Bot account. Open **Agent delegation → Grok Bot → Connect Grok Bot** to check the connection. Palboo reuses an existing provider. First-time setup needs Node.js 22.16+ and npm to install the compatible official BDK, then sign in and verify the account.

In Codex, ask “Have Antigravity review this change,” then follow up in the same chat. The skill calls `palboo agent` from your project. In a full-access chat, Codex can approve delegated tool requests covered by your task. Other permission profiles keep per-request review.

For Grok, register `~/.config/palboo/agent-adapters/grok.json` with `{"command":["grok","agent","--no-leader","stdio"]}`. Existing requests and responses remain available. If upgrading from Palboo Agents, remove `agent-delegation@palboo-local` after installing the Skill. [Architecture and adapters](src/agent_runtime/AGENTS.md) · [Read historical conversations](src/agent_runtime/HISTORY.md)

## Task list

### Editing and keyboard shortcuts

Click an editable name to rename it. Double-click to open a branch or task details. Right-click a task for editing and clipboard actions. In `./Project/Release`, click “Release” to rename the list or double-click “Review release notes” to edit its notes. Read-only lists and recurring reminders cannot be renamed here.

| Focus | Action |
|---|---|
| Path | Click `./` for the overview, an ancestor to go back to that level, or the current name to edit it. Click “…” to show hidden levels. |
| Group, list, section, task or subtask name | Press Return to edit, or `⌘ Return` to open a branch or task details. When renaming, Return or leaving the field saves. Esc cancels. Click Save after editing notes or other fields in details. |
| Disclosure icons | Click the icon to expand or collapse. On group or list icons, use `↑ ↓` to move and `← →` to collapse or expand. |
| Row + | Hover or focus a row. Add a list under a group, a task under a list or section, or one level of subtasks under a task. In a list-level input, click Make section or type two hashes and a space. |
| New task input | Return saves and continues. `⌘ Return` saves and stops. Return on an empty line exits. Esc discards this line. |
| Hierarchy and order | On a new line or eligible task title button, `Tab` nests under the preceding parent in the same section. `Shift Tab` promotes. These keys change existing tasks immediately. Where supported, `⌥ ↑` and `⌥ ↓` reorder siblings. |
| Completion | Click the circle or press Space on a focused circle. Completing a parent also completes its open children. Restoring it brings back only those children. The branch icon toggles subtasks. The toolbar expands or collapses the current scope. |
| Dragging | Drop a task on the highlighted center of another root task to nest it. Drop on a list or section heading to move it there. Use insertion lines to reorder siblings. A parent with children cannot be nested. Moving between Apple lists requires a synced individual item, two writable lists in the same account and native hierarchy support. |
| Clipboard | Right-click a task or focus its title. Copy the title and notes with `⌘C`, cut with `⌘X` and paste at the current level with `⌘V`. Choose Paste as subtask on a parent to nest the item. Cut moves the original on paste. For plain text, the first line becomes the title and the rest become notes. |
| Undo and redo | Use the context menu, `⌘Z` or `⇧⌘Z`. Text fields retain system editing shortcuts. The panel keeps up to 30 recent task edits, completions, moves and additions in memory. Undoing a synced addition requires confirmation before deletion from both apps. External changes, attachments and catalog operations may prevent undo. |

Use `⌘`-click on task titles to select or deselect individual tasks. `Shift`-click another title to select a range. Drag any highlighted title into the composer to add just the selected tasks in list order. Press `Esc` to clear the selection. Dragging an unselected parent still includes its subtasks. Palboo uses Markdown headings for lists (`##`) and sections (`###`), keeping task titles and notes as written. If your draft already contains text, Palboo appends the headings and tasks without an introduction. You choose when to send.

### Apple Reminders sync

Open Settings → Task list to connect Apple Reminders. The Palboo package includes the independently versioned Reminders Connector. Click Connect in its setup window, grant access, then refresh and select a writable list. Palboo and Volair discover the same signed service and reuse its existing authorization. The connector can also be updated from its own signed archive. [Reminders Connector releases](https://github.com/0xTotoroX/reminders-connector/releases)

With Reminders Connector 1.4.0 (build 18) or later, press ⌘V while creating a task or subtask or editing a title in a synced list. Previews appear below the line. Click one to remove it. Press Return to save or Esc to cancel. Editing an existing title also saves on blur. A single edit can include up to 16 images totaling 8 MB. Click the photo icon or double-click a task to focus it. Edit the title and notes, paste images, or use the + and thumbnail controls. Click outside to close the panel and reopen the same task to continue. Save in the upper right submits the fields and image changes together. Dragging tasks into chat also attempts to attach their images. Check the draft before sending. Supported lists sync new subtasks and Tab or Shift+Tab changes with Apple. An existing local parent link can be synced from its row. Drag a single title above or below a sibling in the same section, or focus the title and press Option+Up or Option+Down. Ordinary edits remain available with older connectors or missing system features.

When **All lists** is selected in Apple Reminders sync settings, the checklist opens with all groups visible. All groups continue syncing. Existing local indentation is preserved. Codex chats share this setting within the current Palboo data environment. The local Reminders Connector supplies groups and sections. Confirmed Apple deletions propagate to Palboo. Items with pending local edits remain available for review. Enable automatic deletion of empty Apple sections in task list settings to remove sections after confirming they contain no reminders, including completed ones.

With Reminders Connector 1.0.0 or later, open **Task list → Manage Apple lists and sections** to browse, create, rename, or delete them. Choose a group when creating a list, including an empty group. Edits in Apple appear under the same IDs in Palboo. Manual deletion requires an empty list or section. Completed reminders count as contents. In all-lists mode, enable automatic empty-list cleanup to remove writable lists from Apple and Palboo after five continuous minutes with zero reminders. The default destination and lists with pending local tasks are protected. With Reminders Connector 1.1.0 or later, the same setting also removes Apple groups after five continuous minutes without any lists or child groups.

With Reminders Connector 1.2.0 or later, enable **Also delete Apple lists containing only completed reminders** to count only incomplete reminders during those five minutes. Completed reminders are deleted with the list.

## Codex Step Checklist

Enable **Codex Step Checklist** under **Tasks & collaboration**. Palboo enables the local Codex `update_plan` tool and adds a separate rule to your global instructions. New chats use the native checklist for tasks with three or more major steps. Quick questions and short tasks skip it.

Turning it off disables the tool and removes only the Palboo rule. Check the setting with `palboo config get codex-update-plan`.

## Cross-Agent Memory Boost

Install or update the Palboo plugin in Codex and enable it, then turn on **Cross-Agent Memory Boost** under **Overview → Tasks & collaboration**. When you ask about a past Antigravity chat, Codex can use the bundled read-only lookup script.

The Palboo background service manages a local Codex instruction. Turning the switch off removes only that rule. Use `palboo config get cross-agent-memory` to check availability and status. The older standalone skill remains supported.

## Get started

1. **Open the workspace** by clicking Palboo in the Dock. Click again with the workspace in front to hide it. Open Settings from the Palboo menu in the macOS menu bar or the **…** menu in the workspace. Opening settings again in the same chat reuses its tab. Opening settings from another chat closes the previous settings tab once the new one is ready and discards unsaved edits in the old tab.
2. **Choose your tools:** choose the workbench location and preset in **Overview**. Use the list below to enable features and choose their placement. Select a name for its preview and settings. Use **Window materials** in advanced mode to customize the finish, and choose the language under **General** with advanced settings enabled.
3. **Set up suggestions:** choose a model in **Follow-up suggestions**, **Prompt enhancement**, or **Terminology**. Each page loads the available Codex catalog and defaults to **Follow current Codex chat**. **Test connection** sends a fixed sample through your Codex CLI. Choose manual or automatic generation in **Follow-up suggestions**.

The sidebar groups pages under Interface, Features and System. Ordinary mode keeps Backup & restore in General. Advanced mode gives Backup & restore and Codex connection their own pages under System. Development builds also show Development source. On narrow screens, select the page title to open the two-column menu. Library, model group, and layout preset management open in the same settings area; **Back to settings** retains your draft.

Suggestions fill the composer by default. If you already have a draft, Palboo appends to it without sending.

Bot follow-up uses the previous call when it belongs to the current chat. If that record is unavailable after a reload, a recent reply can still enable a follow-up draft. Palboo appends the request to your existing draft and places the cursor at the end. You choose when to send.

Grok Bot **Recent messages** opens a directory of previews. Select a preview to read that Bot’s latest full reply with Markdown formatting; Back restores your place in the directory. Clicking a Bot in the original list still prepares a question in the main chat. Reading uses the account-verified local Grok Bot cache and does not consume unread replies. If a reply is missing or incomplete, open that Bot in Grok Bot to sync it; attachments remain available in Grok Bot.

<details>
<summary>Workspace controls and shortcuts</summary>

| Action                                                 | Result                                     |
| ------------------------------------------------------ | ------------------------------------------ |
| Press `Alt+Enter` in the workspace             | Move between the chat and desktop.         |
| Drag a heading or tab to another panel's edge / center | Split the layout / group features as tabs. |
| Click a stacked panel's active icon                    | Fold the panel or restore its split size. |
| Double-click a heading or tab, or press `Shift+Enter` on a tab | Toggle focus. `Esc` also restores the split. |
| Drag an edge or divider                                | Resize the workspace or its panels.        |

Click Palboo in the macOS menu bar to show or hide the workspace. Under **Workspace position**, choose **In-app overlay**, **Chat sidebar**, or **Desktop window**. A checkmark shows the current position. Moving a hidden workspace keeps it hidden. Startup and shutdown notifications have their own preferences.

The menu bar and the **…** menu in each location share the same positions, system presets, and applicable custom presets. Use **…** to save or manage layouts. The desktop window also offers **Always on top**. All settings open inside ChatGPT's built-in browser, and **Manage presets…** goes directly to preset management in the full settings page. Use **Top tabs** or **Left tabs** to group all open workspace features into one tab bar. The **Two columns** preset groups reading tools on the left and action tools on the right. Merging a tab into a group keeps its row or column. Dragging a divider to merge a group into a single tab also keeps the group’s original direction. Reorder tabs by dragging between them or using Alt with the direction keys. **Undo layout** restores the previous arrangement in the current workspace. Save and switch feature combinations, splits, tab position, tab order, and divider proportions; manage presets under **Layout & position → Layout presets**. Switching preserves drafts and reading position. Presets use features already open in the main workspace and leave pinning and appearance unchanged.

Palboo docks at the far right of the entire tab pane. Switching tabs, including file previews and webpages, preserves the main chat’s line breaks and reading position. The outline follows the main chat when viewing a non-chat tab, or the selected chat when both panes show chats. In a narrow window, opening the workspace from the Dock or menu bar places the sidebar over the chat.

Drag the left edge of the Palboo sidebar to resize it. At its narrowest, drag another half of that width to the right to close it. Before releasing, pull back to the minimum width to reopen it. If you release while closed, the eyes button restores the width you started with.

The sidebar, page overlay, and desktop window each keep their layout; switching positions preserves drafts and reading position. Older embedded workspaces open in the shared workspace with their saved position and layout preferences. Saved prompts use their own feature tab. An edge/notch panel can coexist with the main workspace, follow Codex's display, or stay on a chosen display. Hover or press `Command+Shift+M` to expand it. Palboo is available in new chats and Dots and keeps the workspace’s open or closed state when switching chats. Actions that need a response become available after a reply.

Palboo settings use their own layout, system type, shared control sizes, and ChatGPT colors. Enable **General → Advanced settings** to customize window materials, fonts, and startup feedback. The header then lets you choose Auto, Light, or Dark. Both modes allow choosing where the workspace and features appear. All four surfaces start with a solid black finish. The workspace preview uses the saved finish for each location. Hiding advanced settings keeps your choices in effect. In **Overview → Workspace fonts**, you can customize the chat sidebar, page overlay, desktop window, and edge/notch panel. Each keeps its existing preference. By default, settings follow the system language and ChatGPT’s light or dark appearance. Enable **General → Advanced settings** to choose a language or switch between Release and Development. Language preferences leave personal content intact. The website keeps its own language choice. Its interactive demos reuse the settings page's actual previews with isolated example data. A fixed feature list on the left switches one preview on the right as you scroll, or when you click or use the keyboard. Try the features without leaving the shared frame; drafts, tasks and favorites survive switching. Small screens use a horizontal feature list with readable controls. These examples need no account connection. The original brand opening and mouse-following eyes remain. A complete desktop display leads into the same live screen as you scroll, then shows placements and materials in turn. Manual controls remain available, with a static layout for reduced motion.

</details>

<details>
<summary>Stepwise directions and quick prompts</summary>

**Follow-up suggestions** offers three direction sources:

- **Explore:** discover directions from the current exchange.
- **Choose directions:** search twelve built-in directions or your own, then drag to reorder selections (`Alt+Up/Down` also works).

For local Work chats, Stepwise reads the latest completed question and final answer from the linked chat’s local record. It can use the page when that record is unavailable. Follow uses the most recently active chat, and Lock keeps the chat you selected.

New configurations use the complete latest question and answer, with up to three suggestions. Fewer or no suggestions may be returned when appropriate. Existing limits are retained.

Manage directions in **Next steps**. Built-in edits and custom directions stay local; built-in wording can be restored. Choose whether a click fills or sends, or drag a suggestion into its linked composer.

**Saved prompts** manages up to eight presets and its own click mode. Full content comes first: short phrases appear directly and long instructions expand on demand. Short names are optional; enable **Show names only** for a compact view. Add, edit, and confirm deletions directly in the phrase panel too. It works with Stepwise disabled and preserves existing phrases and click behavior. Existing drafts are always preserved and appended to, never sent automatically.

</details>

<details>
<summary>Your glossary: add, import, export, and reset</summary>

Turn on **Terminology** under **Overview** for annotations and definitions. Browse the current chat, favorites, or mastered terms; optionally jump from a term to its context. Enable **Allow on-demand term analysis**, then click **Analyze terms in this chat** in the panel header to send up to three recent completed exchanges to your configured model. With online lookup enabled, that analysis also checks new terms. Click again to retry a failed analysis. With analysis disabled, annotations use local glossary matching.

Enter a term name or upload a file up to **8 MB**. On your next deliberate main-chat message, **that chat's current Agent** receives the task to research the term or parse the file. Formats, web access, and file access depend on the Agent. Failed tasks can be reviewed and retried.

Export includes personal additions, favorites, and mastered terms. Reset deletes personal additions, uploaded files, and pending tasks, while keeping the base glossary and its favorites/mastery. Older entries without source records are kept as base entries. Your personal glossary is never bundled into release downloads.

</details>

<details>
<summary>Models, Bots, and connections</summary>

- **Model switching** controls the current Codex input target, while auxiliary features can follow that chat or use a fixed menu model. Codex supplies the models, reasoning levels, and speed options. Choose columns under **Settings → Model switching → Visible reasoning levels** or select **Show all**. A hidden active level appears beside the model name. Presets still apply their saved levels. Use the bookmark to save a setup and the pencil to rename, replace, or delete a preset. Presets blend into the current workbench background. In development mode, they also appear above the composer at the bottom of the conversation. They hide when you scroll up. In the Work/Codex model list, hover over a model and click a level on the dial to set both the model and reasoning effort. Drag the handle outward to reveal supported speeds. Click a visible arc to select both speed and effort, or click **Standard** or a lightning icon above an arc to change only the speed. Click the model name to return to the native compact menu.
- Click a dot in the **∞** column after Ultra to use Persistent mode on a supported model. Click the selected dot again to restore the previous reasoning level. **Settings → Model switching → Show Persistent mode ∞** is on by default. Turning it off hides the column and the ∞ option on the development dial. Your current selection and saved presets stay unchanged.
- Click the lightning bolt to toggle Standard and Fast. On models that support Ultra Fast, double-click to enter it and click once to return to Standard. Right-click or press Down on the button to choose a speed.
- **Auxiliary features** use the same Codex menu catalog as quick switching, even when quick switching is disabled. In follow mode Palboo reads the source Codex chat’s model at the start of each request. Ordinary ChatGPT menu options are excluded. An unconfirmed selection or a model the CLI rejects results in an error.
- The old shared Codex choice carries over to all three features, which can each override it. Upgrading a legacy custom API setup requires a separate Codex selection in each feature before it can generate. Follow-up suggestions read the complete latest question and answer. Prompt enhancement reads the current draft. Previous Smart selection preferences use automatic exploration. Your direction library and manual selections carry over.
- **Grok Bot** is optional and off by default. Connect the provider in **Agent delegation → Grok Bot → Connect Grok Bot**. Palboo manages the MCP server and skill. The panel shortcut opens the Grok Bot app, including when profiles are stale. Consultations append to the composer without sending; closing the panel does not stop remote Bot work.
- When the connected ChatGPT app quits, the Palboo backend and windows close.
- Enable **Advanced settings** in **General** to use **Codex connection**. You can pause integration while retaining settings, tasks, and drafts. Optional monitoring runs only with advanced settings on and the monitor in view.
- Local chat archiving is enabled by default. Turn it off in **Overview**. After turning it back on, create and confirm a fresh preview to archive chats. Open **Chat archive** to load the local Codex chat count and select filters. The preview lists every matching session with its title, chat ID, CLI, project, and date. It also identifies running sessions and linked scheduled tasks. Restore chats in **ChatGPT → Settings → Archived chats**, filtered to **Local**. Run `palboo config archive-local-chats --list` to see CLI IDs, `palboo config archive-local-chats --cli codex` to preview local Codex chats, add `--sessions` to include the session list, and `palboo config archive-local-chats --confirm <preview-id>` to apply that preview.
- Select **Codex cloud chats** as the archive scope in Settings, or add `--cloud` to the CLI list or preview command. Confirmation uses the source recorded in the preview.
- Choose **All scopes** to review local Codex, Codex cloud, standard ChatGPT, and ChatGPT Work together. Use `palboo config archive-local-chats --all --keep-pinned --sessions` for the same preview. Use `--protect` to also keep running Codex chats and those with scheduled tasks. Each source shows its own count. One confirmation applies the displayed list. If a write fails, remaining chats stay in place.
- Select **Standard ChatGPT chats** or run `palboo config archive-local-chats --chatgpt --list` to see their count. Filter by project or date and keep pins or each project’s most recent chats. Use `--chatgpt --keep-pinned --sessions` to preview. Select **ChatGPT Work chats** or use `--chatgpt-work --list` to count Work chats. Use `--chatgpt-work --keep-pinned --sessions` to preview them. Both scopes exclude temporary chats.
- To archive unpinned chats outside projects, preview with `palboo config archive-local-chats --project projectless --keep-pinned`. The preview reports running chats and linked scheduled tasks that confirmation would affect. Chats with unresolved project membership count as outside projects.
- Combine a CLI with a project, inactive days or a date range, and the number of recent chats to keep per project. Dates use the connected Mac's calendar and include both endpoints. A scheduled cleanup can preview with `palboo config archive-local-chats --cli codex --inactive-days 7 --keep-recent 3 --protect` and confirm that preview. Protection keeps pinned and running chats and chats with linked scheduled tasks.
- The archive command follows Palboo's saved run mode and the active worktree in development mode. Use `--data-dir` to select a specific running instance. The command needs permission to connect to the local Palboo backend.

</details>

### Notes & Web

Enable **Notes & Web** under **Overview** to show folders and websites in the existing Palboo panel. In **Notes & Web → Local notes → Add folder**, choose a detected Obsidian vault or any local Markdown folder, then save. Add up to 16 folders and open each in its own ChatGPT browser tab; the reader sidebar also switches between authorized folders. Picking a folder only fills the draft. Removing an entry keeps its files. Additional image folders belong to the selected notes folder. Custom HTTP(S) websites support editing and reordering. No separate rail icon, official plugin or public deployment is needed.

The reading home offers recent notes and a first-use folder tree. The reader supports unified title/path/full-text search (`Cmd/Ctrl+O` or `Cmd/Ctrl+K`), wikilinks and display aliases, heading/block links, backlinks, local images, and GFM tables/task lists/code. Duplicate links offer a choice. The folder tree uses crisp single-line rows with full-path hover tooltips, open/closed folder icons, puts underscore-prefixed folders first, and sorts numbers naturally. Drag the sidebar between 180–520px, double-click to restore 268px, or collapse it completely; directory and search buttons open a temporary drawer without moving the article. Pin the drawer to keep it alongside the article; sidebar header actions reveal the current note or collapse all folders. Interactive breadcrumbs show the note path and reveal clicked folders in the tree. Search results highlight and reveal matches; backlinks reveal the corresponding link in the source note. Hover or focus an internal link to preview a short excerpt without leaving the note; previews do not load images or add reading history. The right reading-information panel switches between the active outline and backlinks; it scrolls independently on wide layouts and opens as a drawer on narrow ones. Back/forward buttons stay within reader history, restore reading positions, and retain drafts when a save conflict blocks navigation. The sidebar switches between **Files** and **Recents**, sharing the home page’s folder-scoped reading record; search still covers the whole folder and clearing it returns to the selected tab. Math expressions (`$…$` inline and `$$` blocks) render with local KaTeX. Fenced `mermaid` blocks render as diagrams with source, copy and zoom controls. Both engines load on demand, follow the reading theme and keep source visible on failure; diagram configuration, HTML and resource-loading syntax are unsupported. Leading H1 headings appear above the collapsible Frontmatter properties and tags card; callouts support type colors and `[!note]+` / `[!tip]-` folding, alongside `==highlights==`, inline tags and labeled code blocks with copy actions. It reads files directly, including when Obsidian is closed; refresh or return to the reader to see saved changes. Reading leaves files unchanged. The collapsible sidebar holds the vault name, refresh, and a direct **Notes folder settings** button. Click **Edit note** to edit Markdown source; changes autosave after a short pause. Saves check the file version, so external edits produce a conflict and keep your draft. Unsaved edits block note switching and trigger a browser leave warning. `.obsidian` stays unchanged. Palboo stores website preferences in its own data directory; the text index is in memory and reading positions remain in the reader session. Sidebar width and pinning are saved in Palboo’s data directory and included in settings backups; open the reader once after upgrading to migrate the existing browser preferences. Up to eight recent note IDs persist in local browser storage for the reader origin; recent IDs are scoped to the authorized folder and contain no note text. Editing drafts remain in memory until saved.

The reader binds only to `127.0.0.1` on a separate port with a credential for each folder; unchanged grants reuse that origin and access across backend restarts when available. Changing or removing a folder's authorized paths invalidates only that folder's old access links. Hidden files, symbolic links and files outside the approved roots are refused. Remote images load only when clicked; raw HTML/scripts and Obsidian plugins do not execute. XLSX/XLS/XLSM/XLSB/ODS and UTF-8 CSV/TSV files have sheet selection and paginated previews. They show cached values (uncomputed XLSX formulas remain text); formulas/macros never execute, and spreadsheet files are not edited. Previews do not reproduce Excel charts or full styling. Note embeds open as links; Dataview/Canvas are not rendered. Limits: 8 MB per note, 32 MB per image/workbook and 128 MB of indexed note text. Workbook previews support up to 100,000 rows, 512 columns and 200 sheets; CSV and dense legacy ranges are limited to two million cells. Skipped notes are reported. Opening or searching does not invoke a model or attach note text to a chat.

Click a JSON, JSONL, TXT, LOG, SRT or VTT file in the same directory tree to read its original text in place. These files are read-only, must use UTF-8, and are limited to 8 MiB each. Search matches their filenames and paths; the file body is loaded only when opened.

The same configuration is available through `palboo config get web-library`, `palboo config schema web-library`, and `palboo config catalog vaults`. Save the complete `folders` array with `palboo config set web-library --json '{"folders":[{"id":"notes","name":"Notes","path":"/absolute/path/to/notes","attachments":[]}]}' --confirm`; retain existing entries when adding another folder. `palboo config open-website folder:notes` opens that folder. The legacy `vault`/`attachments` fields and `open-website obsidian` still address the first folder. Changing grants or removing saved websites requires `--confirm`. No files are installed in the vault.

## Maintenance and development

When adding a feature or extending where it appears, follow the [feature integration and audit checklist](AGENTS.md#新功能接入与审计).

<details>
<summary>Update or uninstall</summary>

Use **General → App updates** for updates. For manual replacement or uninstallation, stop Palboo first:

```sh
"/Applications/Palboo.app/Contents/MacOS/palboo" stop
```

For a manual update, replace the **whole App** with the new one. To uninstall, delete `/Applications/Palboo.app`. Saved data stays in `~/Library/Application Support/palboo/`; delete that directory only if you also want to erase your data.

Source installations use `~/.local/bin/palboo stop`; also remove that executable when uninstalling.

Upgrading from CodexBuddy or Codex Companion? Stop the old service with `~/.local/bin/codex-buddy stop` or `~/.local/bin/codex-companion stop` first. Palboo migrates the default data directory; independent directories are not merged automatically.

</details>

<details>
<summary>Build from source and contribute</summary>

Use a supported Mac with **Node.js 22.16+**, **Rust 1.88+**, and **Xcode Command Line Tools**.

```sh
git clone https://github.com/0xTotoroX/palboo.git
cd palboo
npm ci
npm run install:dev
```

`install:dev` registers the local development environment and installs the complete Palboo.app if needed. Open Palboo, enable Advanced settings under General, then choose Release or Development under Run mode. Release settings and each source’s development settings, tasks, and data remain separate.

`npm run install:local` builds a complete App using the same structure as the DMG and retains the compatible CLI. Updates preserve data. Existing Dev Dock entries move to Palboo; the old Dev App is archived.

Local installation preserves the installed signing identity, or uses the single available Apple development identity on first setup. Missing or ambiguous identities stop the update; without a certificate, first installation uses an ad hoc signature. Switching from ad hoc signing may require one new macOS file-access confirmation. Development startup reuses verified web assets and the existing program when sources, build tools and output are unchanged.

For automated testing, use the headless suites by default. To check compatibility with the installed ChatGPT desktop app, run `node tests/isolated-chatgpt.mjs` in a separate checkout. It opens a hidden instance with a fresh profile and its own Palboo backend, checks background text input, then closes both. The focus behavior has been verified with ChatGPT 26.1204.51411 (36969). A different build requires a fresh focus check. For edit-and-test cycles on macOS, `node --watch-path=ui --watch-path=src tests/isolated-chatgpt.mjs` reruns the check after source changes.

After opening Codex through Palboo:

| Command                                                         | Purpose                                                  |
| --------------------------------------------------------------- | -------------------------------------------------------- |
| `npm run dev`                                                   | Develop against the real Codex connection.               |
| `npm run install:dev`                                           | Register development in the unified Palboo.app.          |
| `npm run dev:settings`                                          | Open development settings and choose a worktree.         |
| `npm run dev:status` | Preview startup/exit notifications without restarting ChatGPT. |
| `npm run dev:stop`                                              | Stop background development.                             |
| `npm run verify`                                                | Verify the release binary and report each check’s duration. |
| `npm run verify:web`                                            | Run frontend and synthetic-browser checks.               |
| `npm run build`                                                 | Build the release binary and settings web app.           |
| `npm run package`                                               | Package a full-App DMG for the current version.   |
| `npm run dev:site` / `npm run build:site` / `npm run test:site` | Preview, build, or check the standalone website.         |

Development configuration is isolated from the everyday installation. UI changes reload; Rust changes rebuild. Reopen Dev after changing launcher scripts, and recreate the launcher after moving the source or Node.js. Switching worktrees preserves their configurations and does not restart Codex.

The standalone website shares the settings previews, native select menus, and segmented controls. Its host sidebar and conversation use synthetic content; preview actions remain local.

GitHub CI checks each main push and pull request, then builds a complete App DMG on the same Mac using the minimum Node.js and Rust versions. Download the build from the workflow artifacts. To release, commit the new version in Cargo/npm and both lockfiles with `.github/release-notes/vX.Y.Z.md`, then push main. After all checks pass, GitHub publishes that exact build automatically and creates its tag. An already published version is left untouched. Patch releases also include a DMG. Release binaries target macOS 14.0.

Publication resumes an owned draft after an interruption. For stable releases it generates `update.json` from the verified DMG and checks both attachments before making the release public. The app reads this file to check for updates without calling the GitHub REST API. If only publication tooling, tests, or documentation changed, run CI / CD manually with `reuse_run_id` set to the original verified run: it checks provenance and publishes the original candidate without rebuilding. Product, build-input, release-note, or workflow changes require a new full build. Artifacts are retained for 30 days.

Frontend checks can run on Linux with Chromium and Cargo, but exclude native verification and do not imply Linux App support. Building and packaging do not publish or update an installed App.

See the [project map](AGENTS.md#架构地图l1) for code organization and the [design system](DESIGN.md) for UI conventions. Keep both README editions in sync. Include the version, OS, and reproduction steps in issues; leave out credentials and private conversations.

</details>

<details>
<summary>Agent configuration CLI</summary>

Use the CLI bundled with the App you are running. With Palboo open:

```sh
PALBOO_BIN="/Applications/Palboo.app/Contents/MacOS/palboo"
"$PALBOO_BIN" config --help
"$PALBOO_BIN" config schema
"$PALBOO_BIN" config pages
"$PALBOO_BIN" config action --help
"$PALBOO_BIN" config reminders status
"$PALBOO_BIN" backup status
"$PALBOO_BIN" backup export --output palboo-settings.palboo
"$PALBOO_BIN" backup preview --file palboo-settings.palboo --sections appearance,layout
# Use the previewId returned above after reviewing the scope.
"$PALBOO_BIN" backup apply --preview-id PREVIEW_ID --confirm

"$PALBOO_BIN" config get settings
"$PALBOO_BIN" config set appearance --json '{"settingsTheme":"codex"}' --dry-run
"$PALBOO_BIN" config set appearance --json '{"settingsTheme":"codex"}'
"$PALBOO_BIN" config set settings --file - < settings-patch.json
```

Use `config pages` offline to find the commands for each settings page. `config action test-model --feature next` makes a real model request. Other choices are `prompt-enhancement` and `terminology`. Switching modes or development sources, installing an update, requesting Reminders access and creating a list require `--confirm`. Check the iCloud account before passing its ID with `--source`.

For source installations, set `PALBOO_BIN="$HOME/.local/bin/palboo"`. These examples describe the current source; check `config --help` for commands supported by your installed version.

Online configuration commands follow the saved release or active development instance. In development mode the updated app CLI uses the running worktree’s CLI. An explicit `--data-dir` or `PALBOO_HOME` selects the instance directly. The CLI connects to the backend’s private Unix socket using the same authentication as Settings. Older backends use loopback TCP. The command environment must permit the selected local transport.

Use `config schema <scope>` for nested fields, choices, and examples covering Stepwise, appearance, layouts, model switching, tasks, terminology, and performance. `config catalog models|displays|bots` reads the available catalogs; Codex's switchable models are in `config get model-control`.

```sh
"$PALBOO_BIN" config set terminology --json '{"action":"add-names","names":["Retrieval-augmented generation"]}'
"$PALBOO_BIN" config import terminology --file terms.pdf
"$PALBOO_BIN" config export terminology --format markdown --output my-terms.md
```

Names and files (up to 8 MB) wait for the current chat's Agent on your next message. Exports contain only personal additions, favorites, and mastered terms. `config set terminology --json '{"action":"reset-library"}' --confirm` removes personal content and import jobs while keeping the base glossary and its favorites and mastery records.

The current preset and management entry sit with the main workspace layout in **Layout & position**. Presets saved in the sidebar appear there. Page overlays and desktop windows share their saved presets. Each form keeps its own active layout. Legacy General presets appear in the sidebar.

Run `palboo config workbench state` to inspect visibility, position, and available presets. Use `show` and `hide` to change visibility, `placement sidebar` to move to the chat sidebar, or `builtin tabs-left` to switch to left tabs.

Agents can manage layout presets too: `config get layout` reads presets and the current layout; `config schema layout` lists fields and examples for `main-preset-save`, `main-preset-apply`, `main-preset-update`, `main-preset-rename`, and `main-preset-delete`. Execute them with `config set layout --json`. Overwriting and deleting require `--confirm`, with the same revision and layout checks as the UI.

Use `--data-dir` to target another installation. The CLI does not start or restart Codex. Omitted fields and credentials are retained; arrays, maps, and layout trees replace the full collection. Reads redact secrets. Pass credentials through a file or stdin.

`--dry-run` checks client fields and revisions; the backend validates on save. Destructive or authorization operations need `--confirm`; conflicts are not retried automatically.

</details>

## Privacy

Configuration stays local. Follow-up suggestions, prompt enhancement and optional semantic term analysis send their relevant content through the Codex CLI, using its own account and routing. Glossary tasks go to the current chat's Agent on your next deliberate send. When you delegate with Palboo Agents, the selected agent receives the task and supplied context and uses its own account and tools. The plugin keeps the submitted text, session ID, and returned text locally so you can reopen a task or continue it later. Host updates may affect compatibility.

[GPL-3.0-only](LICENSE) · [Licensing and third-party notices](LICENSING.md)
