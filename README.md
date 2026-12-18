# Task Manager

Local Kanban dashboard for tasks and email / Teams action items. Plain Markdown files in `notes/`.

![The dashboard in light mode: today strip, AI suggestions, the board with notes and subtasks on cards, and the chat on the right](docs/dashboard-light.png)

*The screenshots use made-up items.*

## First run

`bash scripts/start.sh` (or `bun scripts/setup.ts` on its own) asks two things once, your role in a sentence or two and your projects, and writes them to local files that are **not committed**:

- `notes/profile.json`: your description, used in the email and Teams scan prompt (`prompts/triage.md` holds a `{{about}}` placeholder).
- `notes/config.json`: your projects and statuses.
- `deploy/taskmanager.service`: the background service file, rendered from `deploy/taskmanager.service.example` with this folder's path.

Setup never overwrites a file that is already there unless you say so. You also need Bun, and Claude Code signed in with the Microsoft 365 connector (see Scanning).

Run on Windows: `bun src/server.ts` then open http://localhost:4321 (loopback only).
Tests: `bun test`.

- `notes/items/*.md`: one file per item (front matter + Markdown notes; `- [ ]` lines are subtasks)
- `notes/config.json`: statuses, projects and auto-scan settings (written by first-run setup, not committed)
- any other `.md`/`.txt` under `notes/` shows on the Files tab and is editable
- `notes/suggestions.json`: AI suggestions waiting for you to accept (git-ignored, it holds item titles)
- `prompts/triage.md`: the instructions Claude follows when it scans email and Teams
- `prompts/review.md` and `prompts/chat.md`: the instructions for the AI review and the chat

## Scanning

The **Scan now** button runs `claude -p` in the background with read-only access to Outlook and Teams.
Claude Code must be installed and signed in (with the same account that has the Microsoft 365 connector) on the machine that runs the server.

A scan also matches messages to items you already track and moves them: a vendor's "delivered" email, or your own "sent it" reply, can move an item to Done, In progress or Waiting on others. Each move is written into the item's notes with the reason, and it never moves an item into Inbox or out of Done. Set `"autoStatus": false` in `notes/config.json` to keep the notes but move cards yourself.

**Auto-scan** (header button, off by default) makes the server scan by itself while it runs:
every `everyMinutes` (default 120), on `days` (default Mon to Fri), between `startHour` and `endHour` (default 7 to 18, machine local time).
Edit these under `autoScan` in `notes/config.json`.
It does not need the Claude desktop app. Keep it off on any machine that is not the one running the server in the background, and pause the Windows scheduled task "Email and Teams triage" when you switch to this, to avoid two scans.

## AI review and chat

Both use the same signed-in Claude Code connection as a scan, and **neither changes anything until you accept it**.

- **AI review** (header button) sends your items, calendar and system status to Claude and lists what it suggests in the **AI suggestions** panel above the Board: a project, due date, status move, assignee or next subtask for an item, or a **merge** of two items that are about the same work. Each suggestion has a reason. **Accept** applies it and writes the reason into the item's notes, **Dismiss** drops it, and **Accept all** applies everything after one confirmation (merges last; a merge moves one item's notes and links onto the other and removes it). A new review replaces the earlier review suggestions.
- **Chat** (docked on the right of every page; **Chat** in the header shows or hides it) answers questions about your items, calendar, email and Teams, and knows the current state: scan and calendar sync status, item counts, and the suggestions still pending. It has no file or shell access and can only search Outlook, Teams and the calendar, read-only. When you ask for a change, it proposes it under its answer with **Accept** and **Dismiss** buttons. Typing "accept all" accepts everything pending, after the same confirmation. Your conversation is kept in the browser.
- A review or an answer can take a few minutes. If suggestions are too eager, edit `prompts/review.md`.

More in the "AI suggestions and chat" document and its diagram in Throughline.

## Board cards and theme

Header choices, kept in the browser:

- **Notes on cards**: show the first 1, 2, 3 or 5 lines of an item's notes on its card (unchecked subtasks show as "☐" lines among them). Off by default.
- **Subtasks on cards**: show the first 1, 2, 3 or 5 unchecked subtasks as their own list. Off by default. While it is on, the notes preview leaves subtasks out so none shows twice, and cards in **Done** never show subtasks.
- The theme button switches light and dark. Until you press it, the dashboard follows your system setting.

![The dashboard in dark mode](docs/dashboard-dark.png)

## Project brain

Tabs **Projects**, **Contacts** and **Log** hold a page per project (facts, people, a drag-and-connect diagram, notes), the people you deal with, and a log of calls, meetings and notes. They are plain files under `notes/projects`, `notes/contacts` and `notes/log` (git-ignored). Tasks link to a project by name and to contacts by id.

The chat, AI review and scan can propose log entries, contacts (with an estimated role), project facts and project status. Nothing changes until you accept it.

**Meeting notes as Markdown.** Keep notes as `.md` or `.txt` files in the `projects` folder next to this one (or the folders named in `projectFolders` in `notes/config.json`, relative to this folder). **Sync notes** (header, and on each auto-scan) reads up to 5 new or changed files, sending Claude only the text added since the last sync, and queues suggestions. Folder names and an optional `project: <name>` line at the top of a note help it pick the project. The note files are never changed. Instructions: `prompts/notes.md`.

**Chat with it from Claude.** `src/mcp.ts` is an MCP server (stdio, no extra dependencies) that gives another Claude read access to the project pages, contacts, log and board (`list_projects`, `get_project`, `get_contact`, `list_contacts`, `recent_log`, `list_tasks`, `search`, `pending_suggestions`). Its `suggest_log_entry`, `suggest_fact`, `suggest_contact` and `suggest_task` tools only queue suggestions that you accept in the dashboard. Register it for Claude Code with `claude mcp add --scope user taskmanager -- bun <path to this folder>/src/mcp.ts` (add `-e NOTES_DIR=...` if your notes are elsewhere). It reads the files directly, so the dashboard need not be running.

## Calendar

The **Today** strip above the Board shows your Outlook calendar for today. A meeting is highlighted, with its items listed under it, while any item linked to it is not in Done.

- The server reads the calendar the same way a scan reads email: a headless `claude -p` limited to the Outlook calendar search tool, so it can never create or change an event. Instructions: `prompts/calendar.md`. It reads 7 days back and 14 days ahead.
- It syncs when the Board opens and the cache is over 30 minutes old, when you press **Sync calendar**, and whenever a scan starts. If a sync fails, the last good events stay.
- Events are cached in `notes/calendar.json` (git-ignored: it holds meeting titles).
- In an item, pick a meeting under "Links to emails, files and calendar events" and press **Link event**; the link opens the meeting in Outlook. When a scan thinks an Inbox item is about a meeting, it only suggests the link on the card and you press **Link** to accept it.

More in the "Calendar integration" document and the calendar threads in Throughline.

## Running in the background on WSL

Run it from one place only: stop the Windows copy before starting the WSL one (they share `notes/`).

1. In WSL install Bun (`curl -fsSL https://bun.sh/install | bash`) and Claude Code, then run `claude` once and sign in.
2. Check a scan works from WSL (should print a number, not a permission error):
   `claude -p "Use the Teams message search tool with query '*' and afterDateTime yesterday; reply with only how many messages the first page returned." --allowedTools mcp__claude_ai_Microsoft_365__chat_message_search`
3. In File Explorer set this folder to "Always keep on this device" (OneDrive), so WSL does not hit online-only placeholder files.
4. Check the time zone: `date` should show your local time, because auto-scan uses it.
5. Try it by hand: `bash scripts/start.sh`, then open http://localhost:4321 in a Windows browser.
6. Make it a service: run `bun scripts/setup.ts` (it renders `deploy/taskmanager.service` from the `.example` template), then follow the comments in that file (needs `systemd=true` under `[boot]` in `/etc/wsl.conf`; recent WSL has it on).

WSL can shut itself down when nothing is attached to it. If the dashboard disappears after you close your terminals,
keep a session open with a Windows Task Scheduler task at logon running `wsl.exe -d <your distro> -- sleep infinity`.

## License

[MIT](LICENSE).
