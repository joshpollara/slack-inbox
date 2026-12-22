import { HISTORY_LIMIT, PANE_CONTEXT, PANE_MAX_PAGES, PANE_PAGE, THREAD_MAX_PAGES, THREAD_PAGE } from "./config.js";
import { mapLimit } from "./slack.js";
import { escapeText, plain } from "./text.js";

const SKIP_SUBTYPES = new Set(["channel_join", "channel_leave", "group_join", "group_leave"]);
const USER_REF = /<@([UW][A-Z0-9]+)/g;
const SAVED_PAGES = 5;
const MUTED_TTL_MS = 10 * 60_000;
const DIRECTORY_TTL_MS = 10 * 60_000;
const DIRECTORY_PAGES = 20;

export const newer = (a, b) => Number(a) > Number(b);
const byTime = (a, b) => Number(a.ts) - Number(b.ts);

const groupLabel = (name) => (name || "").replace(/^mpdm-/, "").replace(/-\d+$/, "").split("--").join(", ");

function messageText(m) {
  if (m.text) return m.text;
  const attachment = (m.attachments || [])[0];
  if (attachment) return attachment.fallback || attachment.title || attachment.text || "";
  if (m.files?.length) return m.files.map((f) => `File: ${f.title || f.name}`).join("\n");
  return "";
}

const webUrl = (url) => (/^https?:\/\//.test(url || "") ? url : null);

function fileLink(f) {
  const href = webUrl(f.url_private) || webUrl(f.permalink);
  const name = plain(f.title || f.name);
  // Slack keeps an entry without a URL for a deleted file or one past the plan's limit.
  return { label: href ? name || "File" : `${name || "File"} (unavailable)`, href };
}

function attachmentLink(a, text) {
  const href = webUrl(a.title_link) || webUrl(a.from_url);
  // A link preview repeats a URL that the message text already links to.
  const urls = [a.title_link, a.from_url, a.original_url].filter(Boolean);
  if (!href || urls.some((url) => text.includes(escapeText(url)) || text.includes(url))) return null;
  const source = a.author_name ? `Message from ${plain(a.author_name)}` : plain(a.service_name);
  return { label: plain(a.title) || source || href, href };
}

function messageLinks(m) {
  const attachments = m.attachments || [];
  return [
    ...(m.files || []).map(fileLink),
    ...attachments.map((a) => attachmentLink(a, m.text || "")).filter(Boolean),
    ...attachments.flatMap((a) => a.files || []).map(fileLink),
  ];
}

// The timestamp just before `ts`. Reading up to it leaves `ts` unread.
function before(ts) {
  const digits = String(BigInt(ts.replace(".", "")) - 1n);
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
}

// Links in a rich text block need their own element. In plain text Slack finds them itself.
function textElements(text) {
  const out = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/g)) {
    const url = match[0].replace(/[.,;:!?)]+$/, "");
    if (match.index > last) out.push({ type: "text", text: text.slice(last, match.index) });
    out.push({ type: "link", url });
    last = match.index + url.length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

const APPROVAL_EMOJI = ":approval-please:";
const PR_URL = /https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/pull\/(\d+)/g;

// Pull requests a message asks to approve. github.js acts on the fragment.
function approvals(m) {
  const texts = (m.attachments || []).flatMap((a) => [a.pretext, a.title, a.title_link, a.from_url, a.text]);
  const all = [m.text, ...texts].filter(Boolean).join("\n");
  if (!all.includes(APPROVAL_EMOJI)) return [];
  const found = new Map();
  for (const [url, owner, repo, number] of all.matchAll(PR_URL)) {
    found.set(url.toLowerCase(), { label: `${owner}/${repo}#${number}`, href: `${url}/files#slack-inbox-review` });
  }
  return [...found.values()];
}

// The text above the links. Unlike messageText it does not repeat a name the links show.
function messageBody(m, links) {
  if (m.text || links.length === 0) return messageText(m);
  const attachment = (m.attachments || [])[0];
  if (!attachment) return "";
  return attachment.text || (attachment.fallback !== attachment.title && attachment.fallback) || "";
}

export function createStore(client) {
  const cacheKey = `si.cache.${client.base}`;
  const today = new Date().toDateString();
  const names = loadNames();
  const pending = new Map();
  const convRows = new Map();
  const savedMessages = new Map();
  let selfPromise;
  let muted = new Set();
  let mutedAt = 0;
  let directoryItems = null;
  let directoryAt = 0;

  function loadNames() {
    try {
      const stored = JSON.parse(localStorage.getItem(cacheKey));
      if (stored?.day === today) return { bots: {}, ...stored };
    } catch {
      // Unreadable cache is rebuilt.
    }
    return { day: today, users: {}, bots: {}, convs: {} };
  }

  function saveNames() {
    try {
      localStorage.setItem(cacheKey, JSON.stringify(names));
    } catch {
      // The cache is optional.
    }
  }

  function once(key, load) {
    if (!pending.has(key)) pending.set(key, load().finally(() => pending.delete(key)));
    return pending.get(key);
  }

  function self() {
    selfPromise ??= client
      .api("auth.test")
      .then((d) => ({ team: d.team_id, user: d.user_id, teamName: d.team }))
      .catch((e) => {
        selfPromise = undefined;
        throw e;
      });
    return selfPromise;
  }

  function userName(id) {
    if (names.users[id]) return Promise.resolve(names.users[id]);
    return once(`u:${id}`, () =>
      client
        .api("users.info", { user: id })
        .then((d) => {
          const u = d.user || {};
          const name = u.profile?.display_name || u.real_name || u.profile?.real_name || u.name || id;
          names.users[id] = name;
          saveNames();
          return name;
        })
        .catch(() => id),
    );
  }

  // Some integrations send only a bot ID.
  function botName(id) {
    if (names.bots[id]) return Promise.resolve(names.bots[id]);
    return once(`b:${id}`, () =>
      client
        .api("bots.info", { bot: id })
        .then((d) => {
          const name = d.bot?.name;
          if (!name) return "App";
          names.bots[id] = name;
          saveNames();
          return name;
        })
        .catch(() => "App"),
    );
  }

  function convInfo(id) {
    if (names.convs[id]) return Promise.resolve(names.convs[id]);
    return once(`c:${id}`, async () => {
      let info;
      try {
        const c = (await client.api("conversations.info", { channel: id })).channel || {};
        if (c.is_im) {
          info = { kind: "dm", label: "Direct message", person: await userName(c.user) };
        } else if (c.is_mpim) {
          info = { kind: "group", label: groupLabel(c.name) };
        } else {
          info = { kind: "channel", label: `#${c.name || id}` };
        }
        info.hidden = Boolean(c.is_archived) || c.is_member === false;
      } catch {
        return { kind: "channel", label: id };
      }
      names.convs[id] = info;
      saveNames();
      return info;
    });
  }

  async function author(m) {
    if (m.username) return m.username;
    if (m.user) return userName(m.user);
    if (m.bot_profile?.name) return m.bot_profile.name;
    return m.bot_id ? botName(m.bot_id) : "Unknown";
  }

  async function normalize(raw) {
    const mentioned = new Set();
    for (const m of raw) {
      for (const [, id] of (m.text || "").matchAll(USER_REF)) mentioned.add(id);
    }
    await mapLimit([...mentioned], 4, userName);
    const me = (await self().catch(() => ({}))).user;
    return Promise.all(
      raw.map(async (m) => {
        const links = messageLinks(m);
        return {
          ts: m.ts,
          thread_ts: m.thread_ts,
          user: m.user,
          name: await author(m),
          text: messageText(m),
          body: messageBody(m, links),
          links,
          approvals: approvals(m),
          replies: m.reply_count || 0,
          reactions: (m.reactions || []).map((r) => ({ name: r.name, count: r.count || r.users?.length || 1, mine: Boolean(r.users?.includes(me)) })),
        };
      }),
    );
  }

  function who(messages) {
    const seen = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (!seen.includes(messages[i].name)) seen.push(messages[i].name);
    }
    return seen.length > 3 ? `${seen.slice(0, 3).join(", ")} +${seen.length - 3}` : seen.join(", ");
  }

  async function mutedChannels() {
    if (Date.now() - mutedAt < MUTED_TTL_MS) return muted;
    try {
      const prefs = (await client.api("users.prefs.get")).prefs || {};
      const next = new Set();
      for (const id of (prefs.muted_channels || "").split(",")) if (id) next.add(id);
      const all = JSON.parse(prefs.all_notifications_prefs || "{}");
      for (const [id, p] of Object.entries(all.channels || {})) if (p?.muted) next.add(id);
      muted = next;
      mutedAt = Date.now();
    } catch {
      // Without prefs, muted channels are listed like any other.
    }
    return muted;
  }

  async function convRow(c) {
    const sig = `${c.last_read}:${c.latest}:${c.mention_count}`;
    const cached = convRows.get(c.id);
    if (cached?.sig === sig) return cached.row;

    const info = await convInfo(c.id);
    let row = null;
    let unread = [];
    let more = false;
    if (!info.hidden) {
      const lastRead = c.last_read || "0";
      const fetched = (await client.api("conversations.history", { channel: c.id, limit: String(HISTORY_LIMIT) })).messages || [];
      const fresh = fetched.filter((m) => newer(m.ts, lastRead));
      more = fetched.length === HISTORY_LIMIT && fresh.length === fetched.length;
      const me = (await self()).user;
      unread = fresh.filter((m) => !SKIP_SUBTYPES.has(m.subtype) && m.user !== me).sort(byTime);
    }
    if (unread.length > 0) {
      const messages = await normalize(unread);
      const latest = messages[messages.length - 1];
      row = {
        key: `c:${c.id}`,
        kind: info.kind,
        channel: c.id,
        label: info.label,
        who: info.kind === "dm" ? info.person : who(messages),
        snippet: latest.text,
        count: messages.length,
        more,
        mention: info.kind === "channel" && c.mention_count > 0,
        time: latest.ts,
        markTs: c.latest && newer(c.latest, latest.ts) ? c.latest : latest.ts,
        lastRead: c.last_read || "0",
        messages,
      };
    }
    convRows.set(c.id, { sig, row });
    return row;
  }

  async function threadRows() {
    const me = (await self()).user;
    const view = await client.api("subscriptions.thread.getView", {
      limit: "25",
      fetch_threads_state: "true",
      priority_mode: "all",
    });
    const rows = await mapLimit(view.threads || [], 4, async (t) => {
      const root = t.root_msg;
      if (!root?.channel) return null;
      let unread = Array.isArray(t.unread_replies) ? t.unread_replies : [];
      if (unread.length === 0 && root.last_read) {
        unread = (t.latest_replies || []).filter((m) => newer(m.ts, root.last_read));
      }
      unread = unread.filter((m) => m.user !== me).sort(byTime);
      if (unread.length === 0) return null;
      const [info, messages, [rootMessage]] = await Promise.all([
        convInfo(root.channel),
        normalize(unread),
        normalize([root]),
      ]);
      const latest = messages[messages.length - 1];
      const threadTs = root.thread_ts || root.ts;
      return {
        key: `t:${root.channel}:${threadTs}`,
        kind: "thread",
        conv: info,
        channel: root.channel,
        thread_ts: threadTs,
        label: info.kind === "dm" ? info.person : info.label,
        who: who(messages),
        snippet: latest.text,
        count: messages.length,
        more: false,
        mention: false,
        time: latest.ts,
        markTs: latest.ts,
        root: rootMessage,
        messages,
      };
    });
    return rows.filter(Boolean);
  }

  async function loadInbox() {
    const warnings = new Set();
    const [counts, mutedIds] = await Promise.all([
      client.api("client.counts", {
        thread_counts_by_channel: "true",
        org_wide_aware: "true",
        include_file_channels: "true",
      }),
      mutedChannels(),
    ]);
    const convs = [...(counts.channels || []), ...(counts.mpims || []), ...(counts.ims || [])].filter(
      (c) => (c.has_unreads || c.mention_count > 0) && !(mutedIds.has(c.id) && !c.mention_count),
    );
    const rows = await mapLimit(convs, 4, (c) =>
      convRow(c).catch((e) => {
        console.warn("Slack Inbox: conversation failed to load", c, e);
        warnings.add(`Some conversations failed to load (${e.message}).`);
        return null;
      }),
    );
    let threads = [];
    if (counts.threads?.has_unreads) {
      threads = await threadRows().catch((e) => {
        warnings.add(`Thread replies failed to load (${e.message}).`);
        return [];
      });
    }
    return {
      rows: [...rows.filter(Boolean), ...threads].sort((a, b) => Number(b.time) - Number(a.time)),
      warnings: [...warnings],
    };
  }

  async function savedMessage(channel, ts) {
    const key = `${channel}:${ts}`;
    if (savedMessages.has(key)) return savedMessages.get(key);
    let raw;
    try {
      const hist = await client.api("conversations.history", { channel, latest: ts, inclusive: "true", limit: "1" });
      raw = (hist.messages || []).find((m) => m.ts === ts);
    } catch {
      // Thread replies are absent from channel history.
    }
    if (!raw) {
      try {
        const replies = await client.api("conversations.replies", { channel, ts, inclusive: "true", limit: "1" });
        raw = (replies.messages || []).find((m) => m.ts === ts);
      } catch {
        // The message is deleted or the channel is gone.
      }
    }
    if (!raw) return null;
    const [message] = await normalize([raw]);
    savedMessages.set(key, message);
    return message;
  }

  async function loadSaved() {
    const items = [];
    let cursor = "";
    for (let page = 0; page < SAVED_PAGES; page += 1) {
      const data = await client.api("saved.list", {
        filter: "saved",
        limit: "50",
        include_tombstones: "false",
        ...(cursor && { cursor }),
      });
      for (const item of data.saved_items || []) {
        const open = item.state !== "completed" && item.state !== "archived";
        if (item.item_type === "message" && item.item_id && item.ts && open) items.push(item);
      }
      cursor = data.response_metadata?.next_cursor || "";
      if (!cursor) break;
    }
    const rows = await mapLimit(items, 4, async (item) => {
      const [info, message] = await Promise.all([convInfo(item.item_id), savedMessage(item.item_id, item.ts)]);
      const inThread = message?.thread_ts && message.thread_ts !== message.ts;
      return {
        key: `s:${item.item_id}:${item.ts}`,
        kind: "saved",
        conv: info,
        channel: item.item_id,
        ts: item.ts,
        thread_ts: inThread ? message.thread_ts : undefined,
        label: info.label,
        who: message?.name || (info.kind === "dm" ? info.person : ""),
        snippet: message?.text ?? "Message unavailable.",
        count: 1,
        more: false,
        mention: false,
        time: item.ts,
        savedAt: item.date_created,
        due: item.date_due > 0 ? item.date_due : undefined,
        messages: message ? [message] : [],
      };
    });
    return { rows, warnings: [] };
  }

  // Pages go back in time from `latest`. `oldest` is not sent: `latest` alone is enough to page.
  async function historyPage(channel, latest, inclusive = false) {
    const data = await client.api("conversations.history", {
      channel,
      limit: String(PANE_PAGE),
      ...(latest && { latest }),
      ...(inclusive && { inclusive: "true" }),
    });
    const raw = [...(data.messages || [])].sort(byTime);
    return { raw, more: Boolean(data.has_more) && raw.length > 0 };
  }

  const shown = (raw) => normalize(raw.filter((m) => !SKIP_SUBTYPES.has(m.subtype)));

  async function threadContext(row) {
    const found = new Map();
    let cursor = "";
    for (let page = 0; page < THREAD_MAX_PAGES; page += 1) {
      const data = await client.api("conversations.replies", {
        channel: row.channel,
        ts: row.thread_ts,
        limit: String(THREAD_PAGE),
        ...(cursor && { cursor }),
      });
      for (const m of data.messages || []) found.set(m.ts, m);
      cursor = data.response_metadata?.next_cursor || "";
      if (!cursor) break;
    }
    const messages = await shown([...found.values()].sort(byTime));
    return { messages, oldest: row.thread_ts, more: false, truncated: Boolean(cursor) };
  }

  // Messages for the reading pane, oldest first. `oldest` is where loadEarlier continues.
  async function loadContext(row) {
    if (row.thread_ts) return threadContext(row);
    const saved = row.kind === "saved";
    let raw = [];
    let more = true;
    for (let page = 0; more && page < PANE_MAX_PAGES; page += 1) {
      const next = await historyPage(row.channel, raw[0]?.ts || (saved ? row.ts : ""), saved && page === 0);
      raw = [...next.raw, ...raw];
      more = next.more;
      if (saved || raw.filter((m) => !newer(m.ts, row.lastRead)).length >= PANE_CONTEXT) break;
    }
    return { messages: await shown(raw), oldest: raw[0]?.ts, more };
  }

  async function loadEarlier(row, before) {
    const { raw, more } = await historyPage(row.channel, before);
    return { messages: await shown(raw), oldest: raw[0]?.ts || before, more };
  }

  // Once Slack accepts the message nothing here may throw, or a retry would post it twice.
  // `parts` is the text split around mentions. Only a block notifies the people in it.
  async function send(row, parts) {
    const text = parts.map((p) => (p.user ? `<@${p.user}>` : escapeText(p.text))).join("");
    const elements = parts.flatMap((p) => (p.user ? [{ type: "user", user_id: p.user }] : textElements(p.text)));
    const blocks = [{ type: "rich_text", elements: [{ type: "rich_text_section", elements }] }];
    const data = await client.api("chat.postMessage", {
      channel: row.channel,
      text,
      mrkdwn: "false",
      ...(parts.some((p) => p.user) && { blocks: JSON.stringify(blocks) }),
      ...(row.thread_ts && { thread_ts: row.thread_ts }),
    });
    const me = await self().catch(() => ({}));
    const raw = { user: me.user, text, ...data.message, ts: data.ts || data.message?.ts };
    return (await normalize([raw]))[0];
  }

  async function listAll(method, field, args) {
    const items = [];
    let cursor = "";
    for (let page = 0; page < DIRECTORY_PAGES; page += 1) {
      const data = await client.api(method, { ...args, ...(cursor && { cursor }) });
      items.push(...(data[field] || []));
      cursor = data.response_metadata?.next_cursor || "";
      if (!cursor) break;
    }
    return items;
  }

  // Everyone, and the channels and group messages this account is in. `error` is set when either list failed.
  function directory() {
    if (directoryItems && Date.now() - directoryAt < DIRECTORY_TTL_MS) return Promise.resolve({ items: directoryItems, error: null });
    return once("directory", async () => {
      const [users, convs] = await Promise.allSettled([
        listAll("users.list", "members", { limit: "1000" }),
        listAll("users.conversations", "channels", { types: "public_channel,private_channel,mpim", exclude_archived: "true", limit: "999" }),
      ]);
      const items = [];
      for (const u of users.value || []) {
        if (u.deleted || u.is_bot) continue;
        const real = u.real_name || u.profile?.real_name || "";
        const label = u.profile?.display_name || real || u.name || u.id;
        items.push({ kind: "dm", user: u.id, label, detail: real === label ? "" : real, handle: u.name || "" });
      }
      for (const c of convs.value || []) {
        items.push({ kind: c.is_mpim ? "group" : "channel", channel: c.id, label: c.is_mpim ? groupLabel(c.name) : `#${c.name}`, detail: "", handle: "" });
      }
      const error = users.reason || convs.reason || null;
      if (!error) {
        directoryItems = items;
        directoryAt = Date.now();
      }
      return { items, error };
    });
  }

  // A person has a channel only once the direct message is open. Opening it sends nothing.
  async function channelOf(item) {
    return item.channel || (await client.api("conversations.open", { users: item.user })).channel.id;
  }

  async function sendNew(item, parts) {
    return send({ channel: await channelOf(item) }, parts);
  }

  async function markRead(row, ts = row.markTs) {
    if (row.kind === "thread") {
      await client.api("subscriptions.thread.mark", {
        channel: row.channel,
        thread_ts: row.thread_ts,
        ts,
        read: "1",
      });
    } else {
      await client.api("conversations.mark", { channel: row.channel, ts });
      convRows.delete(row.channel);
    }
  }

  async function markUnread(row) {
    const ts = Number(row.lastRead) ? row.lastRead : before(row.messages[0].ts);
    if (row.kind === "thread") {
      await client.api("subscriptions.thread.mark", { channel: row.channel, thread_ts: row.thread_ts, ts, read: "0" });
    } else {
      await client.api("conversations.mark", { channel: row.channel, ts });
      convRows.delete(row.channel);
    }
  }

  const save = (channel, ts) => client.api("saved.add", { item_type: "message", item_id: channel, ts, date_due: "0" });

  const react = (channel, ts, name, on) => client.api(on ? "reactions.add" : "reactions.remove", { channel, timestamp: ts, name });

  async function reopenSaved(row) {
    await client.api("saved.update", {
      item_type: "message",
      item_id: row.channel,
      ts: row.ts,
      mark: "uncompleted",
      date_due: String(row.due || 0),
    });
  }

  async function completeSaved(row) {
    await client.api("saved.update", {
      item_type: "message",
      item_id: row.channel,
      ts: row.ts,
      mark: "completed",
      date_due: "0",
    });
  }

  const knownUser = (id) => names.users[id];

  return { self, loadInbox, loadSaved, loadContext, loadEarlier, send, directory, channelOf, sendNew, markRead, markUnread, save, react, reopenSaved, completeSaved, knownUser };
}
