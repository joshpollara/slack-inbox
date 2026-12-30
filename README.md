# Slack Inbox

A browser extension that lists unread Slack conversations and saved messages in
one Gmail-style tab. It calls Slack with the session cookie the browser already
holds. Nothing is stored outside the browser and no token is configured.

![Slack Inbox listing unread conversations from two workspaces, with one conversation expanded](docs/screenshot.png)

The screenshot shows mock data.

## Status

Unofficial. Not affiliated with Slack. The extension calls the Slack web
client's own endpoints with your browser session. Several of them have no
public documentation and can change without notice.

## Install

1. Open `chrome://extensions` in a Chromium-based browser (Chrome 116 or later).
2. Turn on Developer mode.
3. Choose "Load unpacked" and select the `extension/` directory.
4. Click the Slack Inbox toolbar button.

Settings opens on first run and holds the workspace list as comma-separated
names. A name means `<name>.slack.com`. The browser must be signed in to each
workspace. Rows from all workspaces share one list, each tagged with its
workspace. A workspace that fails reports its own error and the others keep
loading.

After editing files, press the reload button for the extension on
`chrome://extensions`.

## Views

- **Inbox**: one row per conversation with unread messages, plus one row per
  thread with unread replies. Muted channels appear only when they hold a
  mention. Archived channels and channels you have left are skipped. Mark read
  sets the Slack read marker for the conversation or thread.
- **Saved**: in-progress items from Later. Complete marks the item completed.

## Basic and Advanced mode

Slack Inbox starts in Basic mode: the list, with `Enter` or a click to expand a
row, Open, and Mark read. Advanced mode, a checkbox in Settings, adds everything
below up to the key table, and the keys marked Advanced. The choice is kept in
this browser.

In Advanced mode, selecting a row, with a click or `j` and `k`, opens it in the reading pane below
the list. `Enter` expands the row inside the list instead. A conversation shows
its unread messages below an Unread line, with earlier messages above it for
context. A thread shows
its root and all replies. A saved item shows the messages up to the saved one, or
its thread. In a window of 760px or less the pane covers the list.

The reply box posts to the conversation, or to the thread for a thread row. Text
is sent as plain text, so `*` and `` ` `` are not formatting. Typing `@` and part
of a name suggests people. A person picked from the list is mentioned and
notified. An `@name` typed without picking stays text. **Send** does not
mark anything read. **Send and mark read** also marks the messages shown in the
pane, and nothing that arrived unseen. Unsent text is kept per row until the tab
closes. Your own messages do not count as unread.

A message with replies has a button that opens its thread in the pane. The arrow
button in a thread shows the conversation it is in, and `Esc` goes back to where
the thread was opened.

Emoji show by name, such as `:smile:`, in messages and as reactions under them.
Clicking a reaction adds or removes yours. Pointing at a message in the pane shows
React, Save, and Reply in thread, which also starts a thread.

`u` undoes the last Mark read or Complete, step by step, until the tab closes.
`s` saves the latest message of the selected row to Later and leaves the row in
the inbox.

Files and link attachments show as links under their message. A file opens in a
new tab from Slack with your browser session.

A message with `:approval-please:` and a GitHub pull request URL gets an Approve
link. It opens the pull request in a new tab with GitHub's review popup open and
Approve selected, and you submit it. A script, `github.js`, does this on
`github.com` pull request pages. It acts only on tabs opened from these links,
and never submits. If GitHub changes its page, the link still opens the changed
files. The inbox row has the link too when it holds one such pull
request.

Go to conversation opens any person, or any channel or group message you are in,
in the reading pane, unread or not, with the cursor in the reply box. Its pane updates with each refresh. Picking a
person opens the direct message in Slack and sends nothing.

New message sends to one person, or to a channel or existing group message you
are in. The search covers every workspace in the list. `Esc` closes the dialog
and keeps the text. Cancel discards it.

Open goes to one message: the first unread message of a conversation, the first
unread reply of a thread, or the saved message. The Open button opens in the
browser. Its dropdown offers Browser or Desktop app.

**Browser** navigates an open `app.slack.com` tab, or a new tab when none is
open.

| Target | URL under `https://app.slack.com/client/<team>/<channel>` |
|---|---|
| Message | `/<ts>` |
| Thread reply | `/thread/<channel>-<thread_ts>/<ts>` |

The web client accepts timestamps in these paths only in the dotted form
(`1700000000.123456`).

**Desktop app** launches a deep link:
`slack://channel?team=<team>&id=<channel>&message=<ts>`, with
`&thread_ts=<thread_ts>` for a thread reply. The browser asks for permission to
open Slack the first time.

| Key | Action |
|---|---|
| `j` `k` | Move |
| `Enter` | Expand |
| `p` | Open the reading pane (Advanced) |
| `c` | Reply (Advanced) |
| `n` | New message (Advanced) |
| `g` | Go to conversation (Advanced) |
| `Esc` | Leave the reply box, then close the pane (Advanced) |
| `o` | Open in browser |
| `O` | Open in desktop app |
| `e` | Mark read or complete |
| `u` | Undo mark read or complete (Advanced) |
| `s` | Save for later (Advanced) |
| `1` `2` | Inbox, Saved |
| `r` | Refresh |

In a message box, `Enter` sends and `Shift+Enter` adds a line.

The list refreshes every 60 seconds, including while the tab is in the
background, and again when the tab regains focus. The tab title and the toolbar
badge show the unread count.

## Slack methods

`client.counts`, `subscriptions.thread.getView`, `subscriptions.thread.mark`,
`saved.list`, `saved.add`, and `saved.update` are web client methods without public
documentation. `auth.test`, `users.prefs.get`, `users.info`,
`conversations.info`, `conversations.history`, `conversations.replies`,
`conversations.mark`, `conversations.open`, `users.list`, `users.conversations`,
`bots.info`, `reactions.add`, `reactions.remove`, and `chat.postMessage` complete the set. The session token is read from
`/ssb/redirect` on the workspace host.

## Test

`test/mock.test.cjs` loads the extension in Chromium and answers every Slack
request with canned data.

```
NODE_PATH=<dir>/node_modules CHROME=<chromium binary> node test/mock.test.cjs
```

`<dir>` is any directory with the `playwright` package installed.

## License

MIT. See `LICENSE`.
