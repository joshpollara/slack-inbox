import { HISTORY_LIMIT, REFRESH_MS } from "./config.js";
import { createStore, newer } from "./data.js";
import { SlackError, createClient } from "./slack.js";
import { plain, rich } from "./text.js";

const WORKSPACES_KEY = "si.workspaces";
const ADVANCED_KEY = "si.advanced";
const VIEWS = ["inbox", "saved"];

const $ = (id) => document.getElementById(id);
const listEl = $("list");
const noticeEl = $("notice");
const statusEl = $("status");
const refreshEl = $("refresh");
const toastEl = $("toast");
const wsEl = $("ws");
const settingsEl = $("settings");
const menuEl = $("open-menu");
const layoutEl = document.querySelector(".layout");
const paneEl = $("pane");
const paneScrollEl = $("pane-scroll");
const paneStatusEl = $("pane-status");
const earlierEl = $("pane-earlier");
const replyEl = $("reply-text");
const sendEl = $("reply-send");
const sendDoneEl = $("reply-done");

const composeEl = $("compose");
const toEl = $("compose-to");
const gotoEl = $("goto");
const gotoToEl = $("goto-to");
const composeTextEl = $("compose-text");
const composeSendEl = $("compose-send");
const MAX_OPTIONS = 8;
const QUICK_REACTIONS = ["thumbsup", "eyes", "white_check_mark", "heart", "tada"];

// Holding j or k passes over rows without a request for each.
const PANE_DELAY_MS = 150;

const emptyView = () => ({ rows: null, warnings: [], error: null });

const state = {
  view: "inbox",
  selected: null,
  expanded: new Set(),
  hidden: new Set(),
  reading: false,
  // Basic mode is the list alone. Advanced mode adds the pane and everything around it.
  advanced: false,
};

// `data` holds loaded messages, `drafts` unsent text, `sending` posts in flight. All are keyed by row key.
// `opened` is a conversation or thread without a row in the list. `back` is where a thread was opened from.
const pane = { row: null, opened: null, back: null, data: new Map(), drafts: new Map(), sending: new Set(), timer: 0, headSig: "" };

let spaces = [];
let busy = false;
let rerun = false;
let lastRefresh = 0;
let toastTimer;
// Rows marked read or completed, latest last, for undo.
let doneStack = [];

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value != null && value !== false) el.setAttribute(name, value === true ? "" : value);
  }
  el.append(...children);
  return el;
}

function parseWorkspaces(text) {
  const names = text
    .split(/[\s,]+/)
    .map((w) => w.replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.slack\.com$/, "").toLowerCase())
    .filter(Boolean);
  return [...new Set(names)];
}

function savedAdvanced() {
  try {
    return localStorage.getItem(ADVANCED_KEY) === "1";
  } catch {
    return false;
  }
}

function setAdvanced(on) {
  state.advanced = on;
  document.body.classList.toggle("advanced", on);
  if (!on) {
    state.reading = false;
    pane.opened = null;
    pane.back = null;
    for (const dialog of [composeEl, gotoEl]) if (dialog.open) dialog.close();
  }
}

function savedWorkspaces() {
  try {
    return parseWorkspaces(localStorage.getItem(WORKSPACES_KEY) || "");
  } catch {
    return [];
  }
}

function connect(names) {
  spaces = names.map((name) => {
    const client = createClient(name);
    return { name, client, store: createStore(client), me: null, inbox: emptyView(), saved: emptyView() };
  });
  state.selected = null;
  state.expanded.clear();
  state.hidden.clear();
  pane.row = null;
  pane.opened = null;
  pane.back = null;
  doneStack = [];
  pane.data.clear();
  resetCompose();
}

const hiddenKey = (row) => `${row.key}@${row.time}`;

const ORDER = {
  inbox: (a, b) => Number(b.time) - Number(a.time),
  saved: (a, b) => (b.savedAt || 0) - (a.savedAt || 0),
};

function visibleRows(view) {
  return spaces
    .flatMap((space) => space[view].rows || [])
    .filter((row) => !state.hidden.has(hiddenKey(row)))
    .sort(ORDER[view]);
}

function describe(error, space) {
  const host = new URL(space.client.base).host;
  if (error instanceof SlackError) {
    if (error.code === "not_authed") return `Not signed in to ${host} in this browser. Sign in to Slack, then refresh.`;
    if (error.code === "network") return `Cannot reach ${host}.`;
    return `${host} returned ${error.code} for ${error.method}.`;
  }
  return String(error?.message || error);
}

function fmtTime(ts) {
  const date = new Date(Number(ts) * 1000);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
}

function slackUrl(row, target) {
  const { me, client } = row.space;
  // Saved rows target the saved message. Unread rows target the first unread message.
  const ts = row.ts || row.messages[0]?.ts || row.time || row.thread_ts;
  // A conversation reached through Go to has no message to point at.
  if (!ts) {
    if (!me?.team) return `${client.base}/archives/${row.channel}`;
    if (target === "app") return `slack://channel?team=${me.team}&id=${row.channel}`;
    return `https://app.slack.com/client/${me.team}/${row.channel}`;
  }
  if (!me?.team) {
    const query = row.thread_ts ? `?thread_ts=${row.thread_ts}&cid=${row.channel}` : "";
    return `${client.base}/archives/${row.channel}/p${ts.replace(".", "")}${query}`;
  }
  if (target === "app") {
    const thread = row.thread_ts ? `&thread_ts=${row.thread_ts}` : "";
    return `slack://channel?team=${me.team}&id=${row.channel}&message=${ts}${thread}`;
  }
  // The web client accepts message timestamps only in the dotted form.
  const channel = `https://app.slack.com/client/${me.team}/${row.channel}`;
  if (row.thread_ts) return `${channel}/thread/${row.channel}-${row.thread_ts}/${ts}`;
  return `${channel}/${ts}`;
}

async function openInSlack(url) {
  if (url.startsWith("slack:")) {
    window.location.href = url;
    return;
  }
  if (!globalThis.chrome?.tabs) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const [tab] = await chrome.tabs.query({ url: "https://app.slack.com/*" });
  if (tab) {
    await chrome.tabs.update(tab.id, { url, active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 6000);
}

function closeOpenMenu() {
  menuEl.hidden = true;
  menuEl.replaceChildren();
  delete menuEl.dataset.key;
}

function openLinkEl(row, target, className, label) {
  const url = slackUrl(row, target);
  const link = h("a", { class: className, href: url }, label);
  link.addEventListener("click", (event) => {
    event.stopPropagation();
    closeOpenMenu();
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    openInSlack(url);
  });
  return link;
}

function toggleOpenMenu(row, anchor) {
  if (menuEl.dataset.key === row.key) {
    closeOpenMenu();
    return;
  }
  const items = [openLinkEl(row, "web", "menu-item", "Browser"), openLinkEl(row, "app", "menu-item", "Desktop app")];
  for (const item of items) item.setAttribute("role", "menuitem");
  menuEl.replaceChildren(...items);
  menuEl.dataset.key = row.key;
  menuEl.setAttribute("aria-label", "Open in");
  placeMenu(anchor);
  items[0].focus();
}

function placeMenu(anchor) {
  const box = anchor.getBoundingClientRect();
  menuEl.hidden = false;
  const below = box.bottom + 4;
  const fits = below + menuEl.offsetHeight <= window.innerHeight;
  menuEl.style.top = `${fits ? below : Math.max(4, box.top - 4 - menuEl.offsetHeight)}px`;
  menuEl.style.right = `${document.documentElement.clientWidth - box.right}px`;
}

function openReactMenu(row, message, anchor) {
  const pick = (name) => {
    closeOpenMenu();
    react(row, message, name, true);
  };
  const input = h("input", { placeholder: "emoji name", "aria-label": "Emoji name", autocomplete: "off", spellcheck: "false" });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") closeOpenMenu();
    const name = input.value.replace(/^[\s:]+|[\s:]+$/g, "").toLowerCase();
    if (event.key === "Enter" && name) pick(name);
  });
  const quick = QUICK_REACTIONS.map((name) => {
    const button = h("button", { class: "menu-item", type: "button" }, `:${name}:`);
    button.addEventListener("click", () => pick(name));
    return button;
  });
  const box = h("div", { class: "react-menu" }, input, ...quick);
  box.addEventListener("click", (event) => event.stopPropagation());
  menuEl.replaceChildren(box);
  menuEl.dataset.key = `react:${message.ts}`;
  menuEl.setAttribute("aria-label", "Add reaction");
  placeMenu(anchor);
  input.focus();
}

async function react(row, message, name, on) {
  try {
    await row.space.store.react(row.channel, message.ts, name, on);
  } catch (error) {
    toast(describe(error, row.space));
    return;
  }
  // A refresh can have replaced the message while Slack answered.
  const shown = [...(pane.data.get(row.key)?.messages || []), ...row.messages, row.root, message];
  for (const m of new Set(shown.filter((x) => x?.ts === message.ts))) {
    const old = m.reactions.find((r) => r.name === name);
    const count = (old?.count || 0) + (on ? 1 : -1);
    const next = { name, count, mine: on };
    m.reactions = old ? m.reactions.map((r) => (r === old ? next : r)).filter((r) => r.count > 0) : [...m.reactions, next];
  }
  if (isCurrent(row)) renderPane("keep");
  // Replaces a load that began before the reaction and would drop it.
  if (pane.data.get(row.key)?.messages) loadPane(row, "keep");
}

async function saveMessage(row, ts) {
  try {
    await row.space.store.save(row.channel, ts);
  } catch (error) {
    toast(describe(error, row.space));
    return;
  }
  toast("Saved for later.");
  load(row.space, "saved");
}

// The latest message, so the saved item shows the conversation up to it.
function saveRow(row) {
  if (row.kind === "saved") return;
  const message = row.messages.at(-1) || pane.data.get(row.key)?.messages?.at(-1);
  if (message) saveMessage(row, message.ts);
}

function toolsEl(row, message) {
  const tool = (label, run) => {
    const button = h("button", { class: "btn", type: "button" }, label);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      run(button);
    });
    return button;
  };
  const tools = [tool("React", (button) => openReactMenu(row, message, button)), tool("Save", () => saveMessage(row, message.ts))];
  if (!row.thread_ts) {
    tools.push(
      tool("Reply in thread", () => {
        openThread(row, message);
        replyEl.focus();
      }),
    );
  }
  return h("div", { class: "tools" }, ...tools);
}

function attachmentEl({ label, href }) {
  if (!href) return h("span", { class: "attachment" }, label);
  return h("a", { class: "attachment", href, target: "_blank", rel: "noopener noreferrer" }, label);
}

function approveEl({ label, href }, text = `Approve ${label}`) {
  const link = h("a", { class: "btn approve", href, target: "_blank", rel: "noopener noreferrer", title: `Review ${label} on GitHub` }, text);
  link.addEventListener("click", (event) => event.stopPropagation());
  return link;
}

// Emoji appear by name everywhere, as in the text of a message.
// With `onReact`, a click adds or removes your own reaction.
function reactionEl({ name, count, mine }, onReact) {
  const text = count > 1 ? `:${name}: ${count}` : `:${name}:`;
  const className = mine ? "chip mine" : "chip";
  if (!onReact) return h("span", { class: className }, text);
  const button = h("button", { class: className, type: "button", title: mine ? "Remove your reaction" : "Add this reaction" }, text);
  button.addEventListener("click", () => onReact(name, !mine));
  return button;
}

function messageEl(message, isRoot, userName, onReact) {
  return h(
    "div",
    { class: isRoot ? "msg root" : "msg" },
    h(
      "div",
      { class: "msg-head" },
      h("span", { class: "msg-name" }, message.name),
      h("span", { class: "msg-time" }, fmtTime(message.ts)),
    ),
    ...(message.body || message.links.length === 0 ? [h("div", { class: "msg-text" }, rich(message.body, userName))] : []),
    ...(message.links.length > 0 ? [h("div", { class: "attachments" }, ...message.links.map(attachmentEl))] : []),
    ...(message.reactions.length > 0 ? [h("div", { class: "reactions" }, ...message.reactions.map((r) => reactionEl(r, onReact)))] : []),
    ...(message.approvals.length > 0 ? [h("div", { class: "approvals" }, ...message.approvals.map((pr) => approveEl(pr)))] : []),
  );
}

function bodyEl(row) {
  const userName = row.space.store.knownUser;
  const body = h("div", { class: "row-body" });
  if (row.root) body.append(messageEl(row.root, true, userName));
  for (const message of row.messages) body.append(messageEl(message, false, userName));
  if (row.messages.length === 0) body.append(h("div", { class: "meta" }, "Message unavailable."));
  if (row.more) body.append(h("div", { class: "meta" }, `Showing the latest ${HISTORY_LIMIT} unread messages.`));
  if (row.kind === "saved" && row.savedAt) {
    const due = row.due ? ` Due ${fmtTime(row.due)}.` : "";
    body.append(h("div", { class: "meta" }, `Saved ${fmtTime(row.savedAt)}.${due}`));
  }
  return body;
}

const doneLabel = (row) => (row.kind === "saved" ? "Complete" : "Mark read");

function actionEls(row) {
  const openLink = openLinkEl(row, "web", "btn act", "Open");
  openLink.title = "Open in browser (o)";
  const caret = h("button", { class: "btn caret", type: "button", title: "Open in", "aria-haspopup": "menu" }, "\u25be");
  caret.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleOpenMenu(row, caret);
  });
  const doneBtn = h("button", { class: "btn act", type: "button", title: `${doneLabel(row)} (e)` }, doneLabel(row));
  doneBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    done(row);
  });
  return [h("span", { class: "split" }, openLink, caret), doneBtn];
}

function rowEl(row) {
  const subject = h("span", { class: "subject" });
  if (spaces.length > 1) subject.append(h("span", { class: "chip ws-chip" }, row.space.name));
  if (row.kind === "thread") subject.append(h("span", { class: "chip" }, "Thread"));
  if (row.mention) subject.append(h("span", { class: "chip hot" }, "Mention"));
  subject.append(
    h("span", { class: "label" }, row.label),
    h("span", { class: "snippet" }, ` ${plain(row.snippet, row.space.store.knownUser)}`),
  );

  // With several pull requests the row cannot tell which one is meant. The messages list each.
  const prs = new Map(row.messages.flatMap((m) => m.approvals).map((pr) => [pr.label.toLowerCase(), pr]));

  const countCell = h("span", { class: "count-cell" });
  if (row.count > 1) countCell.append(h("span", { class: "count" }, row.more ? `${HISTORY_LIMIT}+` : String(row.count)));

  const head = h(
    "div",
    { class: "row-head" },
    h("span", { class: "who" }, row.who),
    subject,
    countCell,
    h("span", { class: "time" }, fmtTime(row.time)),
    h("span", { class: "actions" }, ...(prs.size === 1 ? [approveEl([...prs.values()][0], "Approve")] : []), ...actionEls(row)),
  );
  head.addEventListener("click", () => {
    state.selected = row.key;
    if (state.advanced) openPane();
    else toggle(row);
  });

  const classes = ["row"];
  if (row.kind === "saved") classes.push("saved");
  if (row.key === state.selected) classes.push("sel");
  const el = h("div", { class: classes.join(" "), role: "listitem", "data-key": row.key }, head);
  if (state.expanded.has(row.key)) el.append(bodyEl(row));
  return el;
}

function renderNotice() {
  const lines = [];
  for (const space of spaces) {
    const view = space[state.view];
    if (view.error) {
      const line = h("div", { class: "notice-line error" }, describe(view.error, space));
      if (view.error.code === "not_authed") {
        line.append(" ", h("a", { href: space.client.base, target: "_blank", rel: "noopener" }, "Open Slack sign in"));
      }
      lines.push(line);
    }
    for (const warning of view.warnings) {
      lines.push(h("div", { class: "notice-line" }, spaces.length > 1 ? `${space.name}: ${warning}` : warning));
    }
  }
  noticeEl.replaceChildren(...lines);
  noticeEl.hidden = lines.length === 0;
}

function render() {
  for (const button of document.querySelectorAll(".nav-item")) {
    if (button.dataset.view === state.view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const unread = visibleRows("inbox").length;
  $("n-inbox").textContent = unread || "";
  $("n-saved").textContent = visibleRows("saved").length || "";
  document.title = unread ? `(${unread}) Slack Inbox` : "Slack Inbox";
  globalThis.chrome?.action?.setBadgeText({ text: unread ? String(unread) : "" });

  const views = spaces.map((space) => space[state.view]);
  const rows = visibleRows(state.view);
  renderNotice();
  if (spaces.length === 0) {
    listEl.replaceChildren(h("div", { class: "empty" }, "Add a workspace in Settings."));
  } else if (rows.length > 0) {
    listEl.replaceChildren(...rows.map(rowEl));
  } else if (views.some((view) => view.rows === null && !view.error)) {
    listEl.replaceChildren(h("div", { class: "empty" }, "Loading."));
  } else if (views.every((view) => view.rows === null)) {
    listEl.replaceChildren();
  } else {
    const text = state.view === "inbox" ? "No unread messages." : "No saved messages.";
    listEl.replaceChildren(h("div", { class: "empty" }, text));
  }
  syncPane(rows);
}

// Matches the pane to the selection. A selected row that a refresh drops stays open, so a draft survives.
function syncPane(rows) {
  const previous = pane.row;
  let row = null;
  if (state.reading && state.selected !== null) {
    row = [...rows, previous, pane.opened].find((r) => r?.key === state.selected) || null;
  }
  pane.row = row;
  paneEl.hidden = !row;
  layoutEl.classList.toggle("reading", Boolean(row));
  if (!row) {
    clearTimeout(pane.timer);
    pane.headSig = "";
    return;
  }
  const moved = previous?.key !== row.key;
  if (moved) {
    replyEl.value = pane.drafts.get(row.key) || "";
    renderReply();
  }
  if (!moved && previous.time === row.time) return;
  renderPane(moved ? "start" : "keep");
  const data = pane.data.get(row.key);
  clearTimeout(pane.timer);
  if (data?.time !== row.time) pane.timer = setTimeout(() => loadPane(row, moved ? "start" : "keep"), moved ? PANE_DELAY_MS : 0);
}

const conversationName = (row) => (row.kind === "dm" ? `Direct message with ${row.who}` : row.label);

const isUnread = (row, message) =>
  row.lastRead ? newer(message.ts, row.lastRead) : Number(message.ts) >= Number(row.messages[0].ts);

function renderPaneHead(row) {
  const sig = `${hiddenKey(row)}:${row.space.me?.team}`;
  if (sig === pane.headSig) return;
  pane.headSig = sig;
  const title = [h("span", { class: "chip ws-chip" }, row.space.name)];
  if (row.thread_ts) title.push(h("span", { class: "chip" }, "Thread"));
  title.push(conversationName(row));
  $("pane-conv").hidden = !row.thread_ts;
  $("pane-conv").textContent = row.thread_ts ? `\u2190 ${row.conv.person || row.conv.label}` : "";
  $("pane-title").replaceChildren(...title);
  $("pane-actions").replaceChildren(...actionEls(row));
}

// `scroll` is "start" for the first unread message, "end", "keep", or "prepend" to hold the view while messages load above.
function renderPane(scroll) {
  const { row } = pane;
  if (!row) return;
  renderPaneHead(row);
  const data = pane.data.get(row.key);
  const loaded = Boolean(data?.messages);
  // Until the context arrives, the pane shows what the row already holds.
  const messages = loaded ? data.messages : [...(row.root ? [row.root] : []), ...row.messages];
  const saved = row.kind === "saved";
  const start = saved || row.opened ? -1 : messages.findIndex((m) => m.ts !== row.thread_ts && isUnread(row, m));
  const cutShort = loaded && data.more && start === 0;

  const els = messages.map((message) => {
    const el = messageEl(message, message.ts === row.thread_ts, row.space.store.knownUser, (name, on) => react(row, message, name, on));
    el.append(toolsEl(row, message));
    const inThread = message.thread_ts && message.thread_ts !== message.ts;
    if (!row.thread_ts && (message.replies > 0 || inThread)) {
      const count = message.replies === 1 ? "1 reply" : `${message.replies} replies`;
      const link = h("button", { class: "btn thread-link", type: "button" }, message.replies > 0 ? count : "View thread");
      link.addEventListener("click", () => openThread(row, message));
      el.append(link);
    }
    if (saved && message.ts === row.ts) el.classList.add("target");
    return el;
  });
  if (start !== -1) {
    els[start].classList.add("first-unread");
    // When earlier unread messages are not loaded, the line would be in the wrong place.
    if (!cutShort) els.splice(start, 0, h("div", { class: "divider", role: "separator" }, "Unread"));
  }
  if (loaded && messages.length === 0) els.push(h("div", { class: "meta" }, "No messages."));
  if (loaded && saved && !row.thread_ts) {
    const end = messages.findLastIndex((m) => !m.sent) + 1;
    els.splice(end, 0, h("div", { class: "meta" }, "Later messages are not shown."));
  }
  if (data?.truncated) els.push(h("div", { class: "meta" }, "This thread is too long to load in full. Open it in Slack."));

  const { scrollTop, scrollHeight, clientHeight } = paneScrollEl;
  const atEnd = scrollHeight - scrollTop - clientHeight < 4;
  $("pane-messages").replaceChildren(...els);
  earlierEl.hidden = !(data?.error || (loaded && data.more));
  earlierEl.disabled = Boolean(data?.busy);
  earlierEl.textContent = data?.error ? "Try again" : cutShort ? "Load earlier unread messages" : "Load earlier messages";
  paneStatusEl.textContent = data?.error ? describe(data.error, row.space) : loaded ? "" : "Loading messages.";
  paneStatusEl.hidden = !paneStatusEl.textContent;

  if (scroll === "end" || (scroll === "keep" && atEnd)) paneScrollEl.scrollTop = paneScrollEl.scrollHeight;
  else if (scroll === "prepend") paneScrollEl.scrollTop = scrollTop + paneScrollEl.scrollHeight - scrollHeight;
  else if (scroll === "keep") paneScrollEl.scrollTop = scrollTop;
  else {
    const anchor = paneScrollEl.querySelector(".first-unread, .target");
    const offset = anchor ? anchor.getBoundingClientRect().top - paneScrollEl.getBoundingClientRect().top : 0;
    paneScrollEl.scrollTop = anchor ? paneScrollEl.scrollTop + offset - 80 : paneScrollEl.scrollHeight;
  }
}

function renderReply() {
  const { row } = pane;
  if (!row) return;
  const sending = pane.sending.has(row.key);
  // Without its message, a saved item may be a thread reply, and the thread to post to is unknown.
  const blocked = row.kind === "saved" && row.messages.length === 0;
  const target = row.kind === "dm" ? row.who : row.label;
  replyEl.placeholder = blocked ? "Message unavailable." : row.thread_ts ? `Reply in thread in ${target}` : `Message ${target}`;
  replyEl.setAttribute("aria-label", replyEl.placeholder);
  replyEl.disabled = blocked;
  replyEl.readOnly = sending;
  sendEl.disabled = blocked || sending;
  sendDoneEl.disabled = blocked || sending;
  sendEl.textContent = sending ? "Sending" : "Send";
  sendDoneEl.textContent = `Send and ${doneLabel(row).toLowerCase()}`;
}

const isCurrent = (row) => pane.row?.key === row.key && spaces.includes(row.space);

function paneData(key) {
  if (!pane.data.has(key)) pane.data.set(key, { messages: null, request: 0 });
  return pane.data.get(key);
}

// Returns true when fresh messages were stored.
async function loadPane(row, scroll = "start") {
  const data = paneData(row.key);
  data.request += 1;
  const { request } = data;
  let result;
  let error = null;
  try {
    result = await row.space.store.loadContext(row);
  } catch (e) {
    error = e;
  }
  if (data.request !== request) return false;
  data.error = error;
  data.earlierFailed = false;
  if (result) {
    const old = data.messages || [];
    const newest = result.messages.at(-1)?.ts || "0";
    const gap = result.more && old.length > 0 && newer(result.oldest, old.at(-1).ts);
    const earlier = gap ? [] : old.filter((m) => newer(result.oldest || 0, m.ts));
    // A message just sent can be missing from the first read after it.
    const sent = old.filter((m) => m.sent && newer(m.ts, newest));
    data.messages = [...earlier, ...result.messages, ...sent];
    if (earlier.length === 0) {
      data.oldest = result.oldest;
      data.more = result.more;
    }
    data.truncated = result.truncated;
    data.seen = newest;
    data.time = row.time;
  }
  if (isCurrent(row)) {
    renderPane(scroll);
    // The status line is above the messages and can be out of view.
    if (error && data.messages) toast(describe(error, row.space));
  }
  return Boolean(result);
}

async function loadEarlier() {
  const { row } = pane;
  const data = row && pane.data.get(row.key);
  if (!data || data.busy) return;
  if (data.error && !data.earlierFailed) {
    loadPane(row);
    return;
  }
  const from = data.oldest;
  data.busy = true;
  earlierEl.disabled = true;
  try {
    const result = await row.space.store.loadEarlier(row, from);
    if (data.oldest === from) {
      data.messages = [...result.messages, ...data.messages];
      data.oldest = result.oldest;
      data.more = result.more;
    }
    data.error = null;
    data.earlierFailed = false;
  } catch (e) {
    data.error = e;
    data.earlierFailed = true;
  }
  data.busy = false;
  if (isCurrent(row)) renderPane("prepend");
}

function openPane() {
  if (!state.advanced) return;
  const rows = visibleRows(state.view);
  if (![...rows, pane.row, pane.opened].some((row) => row?.key === state.selected)) {
    if (rows.length === 0) return;
    state.selected = rows[0].key;
  }
  state.reading = true;
  render();
  listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
}

const convOf = (row) => row.conv || { kind: row.kind, label: row.label, person: row.kind === "dm" ? row.who : undefined };

// A pane row for something the inbox does not list. An inbox row with the same key takes its place.
function openedRow(space, key, conv, fields) {
  return {
    key: `${space.name}/${key}`,
    opened: true,
    kind: conv.kind,
    label: conv.label,
    who: conv.person || conv.label,
    time: "",
    markTs: "0",
    messages: [],
    space,
    ...fields,
  };
}

function select(row) {
  pane.opened = row;
  state.selected = row.key;
  openPane();
}

function openThread(row, message) {
  const conv = convOf(row);
  const ts = message.thread_ts || message.ts;
  const thread = openedRow(row.space, `t:${row.channel}:${ts}`, conv, {
    kind: "thread",
    label: conv.person || conv.label,
    conv,
    channel: row.channel,
    thread_ts: ts,
    root: ts === message.ts ? message : null,
  });
  const data = pane.data.get(thread.key);
  if (data) delete data.time;
  pane.back = { key: thread.key, row, scrollTop: paneScrollEl.scrollTop };
  select(thread);
}

// Returns to the message the thread was opened from, or opens the conversation of a thread row.
function leaveThread() {
  const { row, back } = pane;
  if (!row?.thread_ts) return;
  if (back?.key !== row.key) {
    select(openedRow(row.space, `c:${row.channel}`, row.conv, { channel: row.channel }));
    return;
  }
  pane.back = null;
  select(back.row);
  clearTimeout(pane.timer);
  paneScrollEl.scrollTop = back.scrollTop;
  // The reply count can have changed.
  if (pane.row) loadPane(pane.row, "keep");
}

function closePane() {
  state.reading = false;
  if (paneEl.contains(document.activeElement)) document.activeElement.blur();
  render();
  listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
}

function focusReply() {
  if (!pane.row) openPane();
  replyEl.focus();
}

function describeSend(error, space) {
  const unsure = error.method === "chat.postMessage" && (error.code === "network" || error.code.startsWith("http_"));
  return `${describe(error, space)}${unsure ? " Check Slack before you send it again." : ""}`;
}

async function sendReply(andDone) {
  const { row } = pane;
  const text = replyEl.value;
  if (!row || replyEl.disabled || !text.trim() || pane.sending.has(row.key)) return;
  const data = paneData(row.key);
  const seen = data.seen || row.markTs;
  pane.sending.add(row.key);
  renderReply();
  let message;
  try {
    message = await row.space.store.send(row, splitMentions(row.space, text));
  } catch (error) {
    toast(describeSend(error, row.space));
    return;
  } finally {
    pane.sending.delete(row.key);
    if (isCurrent(row)) renderReply();
  }
  pane.drafts.delete(row.key);
  if (isCurrent(row)) replyEl.value = "";
  data.messages = [...(data.messages || [...(row.root ? [row.root] : []), ...row.messages]), { ...message, sent: true }];
  if (isCurrent(row)) renderPane("end");

  // Others may have written since the last load. Show that before anything is marked read.
  const reloaded = await loadPane(row, "end");
  if (!andDone || !spaces.includes(row.space)) return;
  const limit = newer(row.markTs, seen) ? row.markTs : seen;
  const unseen = data.messages.some((m) => newer(m.ts, limit) && m.ts !== message.ts && m.user !== row.space.me?.user);
  await done(row, reloaded && !unseen ? message.ts : limit);
  if (unseen) refresh();
}

function toggle(row) {
  if (!state.expanded.delete(row.key)) state.expanded.add(row.key);
  render();
}

function move(delta) {
  const rows = visibleRows(state.view);
  if (rows.length === 0) return;
  const index = rows.findIndex((row) => row.key === state.selected);
  const next = index === -1 ? 0 : Math.min(rows.length - 1, Math.max(0, index + delta));
  state.selected = rows[next].key;
  if (state.advanced) {
    openPane();
    return;
  }
  render();
  listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
}

// The people and channels of every workspace, shared by both dialogs.
let directory = [];
const compose = { sending: false };

function setLine(id, text) {
  $(id).textContent = text;
  $(id).hidden = !text;
}

function resetCompose() {
  composePicker.reset();
  composeTextEl.value = "";
  setLine("compose-error", "");
}

function rank(entry, query) {
  const label = entry.label.toLowerCase().replace(/^#/, "");
  const words = `${label} ${entry.detail} ${entry.handle}`.toLowerCase();
  if (label.startsWith(query)) return 0;
  if (words.split(/[\s,._-]+/).some((word) => word.startsWith(query))) return 1;
  return words.includes(query) ? 2 : -1;
}

function search(entries, query) {
  return entries
    .map((entry) => ({ entry, score: rank(entry, query) }))
    .filter((o) => o.score !== -1)
    .sort((a, b) => a.score - b.score || a.entry.label.localeCompare(b.entry.label))
    .slice(0, MAX_OPTIONS)
    .map((o) => o.entry);
}

// The list of matches under or over a text field.
function createOptions(inputEl, optionsEl, choose, showSpace) {
  let options = [];
  let active = 0;

  function draw() {
    const id = (i) => `${optionsEl.id}-${i}`;
    optionsEl.replaceChildren(
      ...options.map((entry, i) => {
        const el = h("div", { class: "option", role: "option", id: id(i), "aria-selected": String(i === active) });
        if (showSpace && spaces.length > 1) el.append(h("span", { class: "chip ws-chip" }, entry.space.name));
        el.append(h("span", { class: "label" }, entry.label), h("span", { class: "snippet" }, entry.detail ? ` ${entry.detail}` : ""));
        // mousedown would move focus out of the field before the click lands.
        el.addEventListener("mousedown", (event) => event.preventDefault());
        el.addEventListener("click", () => choose(entry));
        return el;
      }),
    );
    const open = options.length > 0;
    optionsEl.hidden = !open;
    if (inputEl.getAttribute("role") === "combobox") inputEl.setAttribute("aria-expanded", String(open));
    if (open) inputEl.setAttribute("aria-activedescendant", id(active));
    else inputEl.removeAttribute("aria-activedescendant");
  }

  return {
    current: () => options[active],
    set(next) {
      active = 0;
      options = next;
      draw();
    },
    step(by) {
      active = (active + by + options.length) % options.length;
      draw();
    },
  };
}

// A search field with a list of matches. `target` is the chosen entry.
function createPicker(inputEl, optionsEl, onChoose) {
  const picker = { target: null, render, reset };
  const options = createOptions(inputEl, optionsEl, choose, true);

  function reset() {
    picker.target = null;
    inputEl.value = "";
    render();
  }

  function choose(entry) {
    picker.target = entry;
    inputEl.value = spaces.length > 1 ? `${entry.label} (${entry.space.name})` : entry.label;
    render();
    onChoose(entry);
  }

  function render() {
    const query = inputEl.value.trim().toLowerCase().replace(/^[#@]/, "");
    options.set(query && !picker.target ? search(directory, query) : []);
  }

  inputEl.addEventListener("input", () => {
    picker.target = null;
    render();
  });
  inputEl.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const current = options.current();
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step && current) {
      event.preventDefault();
      options.step(step);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat) return;
      if (current) choose(current);
      else if (picker.target) onChoose(picker.target);
    } else if (event.key === "Tab" && !event.shiftKey && current) {
      event.preventDefault();
      choose(current);
    }
  });
  return picker;
}

// People per workspace for mentions. A failed load is tried again after a minute.
const people = new WeakMap();

function loadPeople(space) {
  if (!people.has(space)) {
    const loading = space.store.directory().then(({ items, error }) => {
      if (error) {
        toast(describe(error, space));
        setTimeout(() => people.delete(space), 60_000);
      }
      return items.filter((item) => item.user);
    });
    people.set(space, loading);
  }
  return people.get(space);
}

// Names inserted from the list. Only these turn into mentions, so a typed @ stays text.
const mentioned = new Map();

function splitMentions(space, text) {
  const known = [...mentioned.values()].filter((m) => m.space === space).sort((a, b) => b.name.length - a.name.length);
  if (known.length === 0) return [{ text }];
  const names = known.map((m) => m.name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|");
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_@])@(${names})(?![\\p{L}\\p{N}_])`, "gu"))) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ user: known.find((m) => m.name === match[1]).user });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// Suggests people while an @name is typed. Must be set up before the field's own Enter and Escape handling.
function createMentions(textEl, optionsEl, getSpace) {
  const options = createOptions(textEl, optionsEl, choose, false);
  const typed = () => /(?:^|[\s(])@([^\s@]+)$/.exec(textEl.value.slice(0, textEl.selectionStart))?.[1];

  async function update() {
    const space = getSpace();
    if (!space || !typed()) {
      options.set([]);
      return;
    }
    const items = await loadPeople(space);
    const query = typed();
    if (space !== getSpace() || !query || document.activeElement !== textEl) options.set([]);
    else options.set(search(items, query.toLowerCase()));
  }

  async function choose(item) {
    const space = getSpace();
    const query = typed();
    options.set([]);
    if (!space || !query) return;
    const items = await loadPeople(space);
    // Two people can share a display name. The handle is unique.
    const shared = items.filter((other) => other.label === item.label).length > 1;
    const name = shared && item.handle ? item.handle : item.label;
    mentioned.set(`${space.name}/${name}`, { space, name, user: item.user });
    textEl.setRangeText(`@${name} `, textEl.selectionStart - query.length - 1, textEl.selectionStart, "end");
    textEl.dispatchEvent(new Event("input"));
  }

  textEl.addEventListener("input", update);
  textEl.addEventListener("blur", () => options.set([]));
  textEl.addEventListener("keydown", (event) => {
    if (event.isComposing || !options.current()) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) options.step(step);
    else if (event.key === "Escape") options.set([]);
    else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) choose(options.current());
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  });
}

createMentions(replyEl, $("reply-people"), () => pane.row?.space);
createMentions(composeTextEl, $("compose-people"), () => composePicker.target?.space);

const composePicker = createPicker(toEl, $("compose-options"), () => {
  setLine("compose-error", "");
  composeTextEl.focus();
});
const gotoPicker = createPicker(gotoToEl, $("goto-options"), openConversation);

async function loadDirectory(statusId) {
  const target = spaces;
  setLine(statusId, "Loading people and channels.");
  const found = await Promise.all(
    target.map(async (space) => {
      const { items, error } = await space.store.directory();
      return { entries: items.map((item) => ({ ...item, space })), error: error && describe(error, space) };
    }),
  );
  if (target !== spaces) return;
  directory = found.flatMap((f) => f.entries);
  setLine(statusId, found.map((f) => f.error).filter(Boolean).join(" "));
  composePicker.render();
  gotoPicker.render();
}

function openCompose() {
  if (spaces.length === 0) {
    openSettings();
    return;
  }
  composeEl.showModal();
  (composePicker.target ? composeTextEl : toEl).focus();
  loadDirectory("compose-status");
}

function openGoto() {
  if (spaces.length === 0) {
    openSettings();
    return;
  }
  gotoPicker.reset();
  setLine("goto-error", "");
  gotoEl.showModal();
  loadDirectory("goto-status");
}

// Uses the inbox row when there is one, so its unread position and actions apply.
async function openConversation(entry) {
  const { space } = entry;
  let channel;
  try {
    channel = await space.store.channelOf(entry);
  } catch (error) {
    if (gotoEl.open) {
      setLine("goto-error", describe(error, space));
      gotoPicker.reset();
    } else {
      toast(describe(error, space));
    }
    return;
  }
  // Closing the dialog while the conversation opens cancels it.
  if (!gotoEl.open || !spaces.includes(space)) return;
  const conv = entry.kind === "dm" ? { kind: "dm", label: "Direct message", person: entry.label } : { kind: entry.kind, label: entry.label };
  const row = openedRow(space, `c:${channel}`, conv, { channel });
  const data = pane.data.get(row.key);
  if (data) delete data.time;
  gotoEl.close();
  state.view = "inbox";
  select(row);
  replyEl.focus();
}

async function sendCompose() {
  const { target } = composePicker;
  const text = composeTextEl.value;
  if (compose.sending) return;
  if (!target) {
    setLine("compose-error", "Choose a person or channel from the list.");
    toEl.focus();
    return;
  }
  if (!text.trim()) return;
  const setSending = (on) => {
    compose.sending = on;
    composeSendEl.disabled = on;
    composeSendEl.textContent = on ? "Sending" : "Send";
    $("compose-cancel").disabled = on;
    toEl.readOnly = on;
    composeTextEl.readOnly = on;
  };
  setLine("compose-error", "");
  setSending(true);
  try {
    await target.space.store.sendNew(target, splitMentions(target.space, text));
  } catch (error) {
    // The dialog covers the toast, so the error goes inside it.
    const message = describeSend(error, target.space);
    if (composeEl.open) setLine("compose-error", message);
    else toast(message);
    return;
  } finally {
    setSending(false);
  }
  resetCompose();
  composeEl.close();
  toast(`Sent to ${target.label}.`);
}

// The pane can show messages newer than the row. Marking covers what was shown.
function shownTs(row) {
  const seen = isCurrent(row) ? pane.data.get(row.key)?.seen : null;
  return seen && newer(seen, row.markTs) ? seen : row.markTs;
}

async function done(row, markTs = shownTs(row)) {
  // Before its messages load, an opened conversation has nothing to mark. Marking 0 would make all of it unread.
  if (row.opened && !Number(markTs)) return;
  const rows = visibleRows(state.view);
  const index = rows.findIndex((r) => r.key === row.key);
  state.hidden.add(hiddenKey(row));
  if (state.selected === row.key && pane.row?.key === row.key && pane.back?.key === row.key) leaveThread();
  else if (state.selected === row.key) state.selected = (row.opened ? null : rows[index + 1] || rows[index - 1])?.key ?? null;
  render();
  const mark = async () => {
    try {
      await (row.kind === "saved" ? row.space.store.completeSaved(row) : row.space.store.markRead(row, markTs));
      return true;
    } catch (error) {
      state.hidden.delete(hiddenKey(row));
      render();
      toast(describe(error, row.space));
      return false;
    }
  };
  const marked = mark();
  doneStack.push({ row, marked });
  await marked;
}

async function undo() {
  const entry = doneStack.pop();
  if (!entry) {
    toast("Nothing to undo.");
    return;
  }
  const { row, marked } = entry;
  // A mark that Slack refused has already put its row back.
  if (!(await marked)) return;
  if (row.opened) {
    toast("Mark read cannot be undone here, because the pane did not show where unread started.");
    return;
  }
  const { store } = row.space;
  try {
    await (row.kind === "saved" ? store.reopenSaved(row) : store.markUnread(row));
  } catch (error) {
    doneStack.push(entry);
    toast(describe(error, row.space));
    return;
  }
  if (!spaces.includes(row.space)) return;
  state.hidden.delete(hiddenKey(row));
  state.view = row.kind === "saved" ? "saved" : "inbox";
  // The row shows at once. The refresh then brings what Slack has.
  const view = row.space[state.view];
  if (!view.rows?.some((r) => r.key === row.key)) view.rows = [...(view.rows || []), row];
  state.selected = row.key;
  render();
  listEl.querySelector(".row.sel")?.scrollIntoView({ block: "nearest" });
  refresh();
}

function show(view) {
  state.view = view;
  state.selected = null;
  render();
}

async function load(space, name) {
  let result;
  let error = null;
  try {
    space.me = await space.store.self();
    result = await (name === "inbox" ? space.store.loadInbox() : space.store.loadSaved());
  } catch (e) {
    error = e;
  }
  if (!spaces.includes(space)) return;
  const view = space[name];
  view.error = error;
  if (result) {
    view.rows = result.rows.map((row) => ({ ...row, key: `${space.name}/${row.key}`, space }));
    view.warnings = result.warnings;
  }
  render();
}

async function refresh() {
  if (busy) {
    rerun = true;
    return;
  }
  busy = true;
  refreshEl.disabled = true;
  statusEl.textContent = "Refreshing";
  const target = spaces;
  await Promise.all(target.flatMap((space) => VIEWS.map((name) => load(space, name))));
  if (target === spaces) {
    const live = new Set(spaces.flatMap((space) => VIEWS.flatMap((name) => (space[name].rows || []).map(hiddenKey))));
    for (const key of state.hidden) if (!live.has(key)) state.hidden.delete(key);
    const keys = new Set(spaces.flatMap((space) => VIEWS.flatMap((name) => (space[name].rows || []).map((row) => row.key))));
    for (const key of pane.data.keys()) {
      if (!keys.has(key) && key !== pane.row?.key && key !== pane.back?.row.key && !pane.sending.has(key)) pane.data.delete(key);
    }
    lastRefresh = Date.now();
    // No row changes when an opened conversation gets messages, so its pane loads them here.
    if (pane.row?.opened) loadPane(pane.row, "keep");
    const loaded = spaces.some((space) => VIEWS.some((name) => !space[name].error));
    statusEl.textContent = loaded ? `Updated ${fmtTime(lastRefresh / 1000)}` : "";
  }
  busy = false;
  refreshEl.disabled = false;
  if (rerun) {
    rerun = false;
    refresh();
  }
}

document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (settingsEl.open || composeEl.open || gotoEl.open || event.target.closest("input, textarea")) return;
  if (event.key === "Enter" && event.target.closest("button, a")) return;
  const menuOpen = !menuEl.hidden;
  closeOpenMenu();
  if (menuOpen && event.key === "Escape") return;
  const row = visibleRows(state.view).find((r) => r.key === state.selected) || pane.row;
  const keys = {
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    Enter: () => row && toggle(row),
    p: () => openPane(),
    c: () => focusReply(),
    n: () => openCompose(),
    g: () => openGoto(),
    Escape: () => {
      if (pane.row && pane.back?.key === pane.row.key) leaveThread();
      else if (pane.row) closePane();
    },
    o: () => row && openInSlack(slackUrl(row, "web")),
    O: () => row && openInSlack(slackUrl(row, "app")),
    e: () => row && done(row),
    u: () => undo(),
    s: () => row && saveRow(row),
    r: () => refresh(),
    1: () => show("inbox"),
    2: () => show("saved"),
  };
  const ADVANCED_KEYS = new Set(["p", "c", "n", "g", "Escape", "u", "s"]);
  const action = state.advanced || !ADVANCED_KEYS.has(event.key) ? keys[event.key] : null;
  if (!action) return;
  event.preventDefault();
  action();
});

for (const button of document.querySelectorAll(".nav-item")) {
  button.addEventListener("click", () => show(button.dataset.view));
}

refreshEl.addEventListener("click", () => refresh());

$("goto-open").addEventListener("click", openGoto);
$("compose-open").addEventListener("click", openCompose);
$("compose-cancel").addEventListener("click", () => {
  resetCompose();
  composeEl.close();
});
// Escape closes the dialog and keeps the text, except while a message is on its way.
composeEl.addEventListener("cancel", (event) => compose.sending && event.preventDefault());
composeTextEl.addEventListener("keydown", (event) => {
  if (event.isComposing || event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  event.preventDefault();
  if (!event.repeat) sendCompose();
});
$("compose-form").addEventListener("submit", (event) => {
  event.preventDefault();
  sendCompose();
});

$("pane-close").addEventListener("click", closePane);
$("pane-conv").addEventListener("click", leaveThread);
earlierEl.addEventListener("click", loadEarlier);
replyEl.addEventListener("input", () => pane.row && pane.drafts.set(pane.row.key, replyEl.value));
replyEl.addEventListener("keydown", (event) => {
  // Enter and Escape during text composition belong to the input method.
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    replyEl.blur();
  } else if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
    event.preventDefault();
    if (!event.repeat) sendReply(false);
  }
});
$("reply").addEventListener("submit", (event) => {
  event.preventDefault();
  sendReply(false);
});
sendDoneEl.addEventListener("click", () => sendReply(true));

document.addEventListener("click", closeOpenMenu);
window.addEventListener("resize", closeOpenMenu);
document.querySelector("main").addEventListener("scroll", closeOpenMenu);
// A reload also moves the scroll position, and must not close a menu in use.
paneScrollEl.addEventListener("wheel", closeOpenMenu, { passive: true });

$("ws-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const names = parseWorkspaces(wsEl.value);
  if (names.length === 0) return;
  try {
    localStorage.setItem(WORKSPACES_KEY, names.join(", "));
  } catch {
    // The list then lasts until the tab closes.
  }
  const advanced = $("advanced").checked;
  try {
    localStorage.setItem(ADVANCED_KEY, advanced ? "1" : "0");
  } catch {
    // The mode then lasts until the tab closes.
  }
  setAdvanced(advanced);
  settingsEl.close();
  connect(names);
  render();
  refresh();
});

function openSettings() {
  wsEl.value = spaces.map((space) => space.name).join(", ");
  $("advanced").checked = state.advanced;
  settingsEl.showModal();
}

$("settings-open").addEventListener("click", openSettings);

$("settings-cancel").addEventListener("click", () => settingsEl.close());

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - lastRefresh > 15_000) refresh();
});

setInterval(refresh, REFRESH_MS);

setAdvanced(savedAdvanced());
connect(savedWorkspaces());
render();
if (spaces.length === 0) openSettings();
else refresh();
