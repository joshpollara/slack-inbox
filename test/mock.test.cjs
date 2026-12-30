// Loads the extension in Chromium and serves canned Slack responses for two workspaces.
// Run: NODE_PATH=<dir with playwright>/node_modules CHROME=<chromium binary> node test/mock.test.cjs

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const EXTENSION = path.resolve(__dirname, "../extension");
const SHOTS = process.env.SHOTS;

const MAIN = "acme.slack.com";
const COMMUNITY = "acme-community.slack.com";
const TOKENS = { [MAIN]: "xoxc-test-token", [COMMUNITY]: "xoxc-community-token" };
const NEVER_READ = "0000000000.000000";

const T = {
  c1Old: "1789999000.000100",
  c1Read: "1790000000.000100",
  c1Join: "1790000100.000100",
  c1First: "1790000200.000100",
  c1Latest: "1790000300.000100",
  d1Latest: "1790000250.000100",
  help: "1790000350.000100",
  root: "1789990000.000100",
  rootRead: "1790000050.000100",
  reply: "1790000400.000100",
  savedTop: "1789000000.000100",
  savedReply: "1788000000.000200",
  savedParent: "1787999000.000100",
};

const users = {
  [MAIN]: {
    U0ALICE: { profile: { display_name: "Alice" }, real_name: "Alice Example" },
    U0BOB: { profile: { display_name: "" }, real_name: "Bob" },
    U0ME: { profile: { display_name: "Me" } },
  },
  [COMMUNITY]: { U0CAROL: { profile: { display_name: "Carol" } } },
};

const channels = {
  [MAIN]: {
    C1: { id: "C1", name: "engineering", is_channel: true, is_member: true },
    C2: { id: "C2", name: "muted-noise", is_channel: true, is_member: true },
    C7: { id: "C7", name: "old-project", is_channel: true, is_member: true, is_archived: true },
    C9: { id: "C9", name: "random", is_channel: true, is_member: true },
    D1: { id: "D1", is_im: true, user: "U0ALICE" },
  },
  [COMMUNITY]: { C1: { id: "C1", name: "help", is_channel: true, is_member: true } },
};

const history = {
  [MAIN]: {
    C1: [
      { ts: T.c1Latest, user: "U0ALICE", text: "ping <@U0BOB> see <https://example.com/doc|the doc> &lt;script&gt;alert(1)&lt;/script&gt;" },
      { ts: T.c1First, user: "U0BOB", text: "deploy is done" },
      { ts: T.c1Join, user: "U0BOB", subtype: "channel_join", text: "<@U0BOB> has joined the channel" },
      { ts: T.c1Old, user: "U0BOB", text: "already read" },
    ],
    D1: [{ ts: T.d1Latest, user: "U0ALICE", text: "got a minute?" }],
  },
  [COMMUNITY]: { C1: [{ ts: T.help, user: "U0CAROL", text: "how do I import state?" }] },
};

const counts = {
  [MAIN]: {
    channels: [
      { id: "C1", last_read: T.c1Read, latest: T.c1Latest, mention_count: 1, has_unreads: true },
      { id: "C2", last_read: T.c1Read, latest: "1790000500.000100", mention_count: 0, has_unreads: true },
      { id: "C7", last_read: NEVER_READ, latest: "1780000000.000100", mention_count: 0, has_unreads: true },
      { id: "C9", last_read: T.c1Read, latest: T.c1Read, mention_count: 0, has_unreads: false },
    ],
    mpims: [],
    ims: [{ id: "D1", last_read: NEVER_READ, latest: T.d1Latest, mention_count: 1, has_unreads: true }],
    threads: { has_unreads: true, mention_count: 0 },
  },
  [COMMUNITY]: {
    channels: [{ id: "C1", last_read: NEVER_READ, latest: T.help, mention_count: 0, has_unreads: true }],
    mpims: [],
    ims: [],
    threads: { has_unreads: false, mention_count: 0 },
  },
};

function respond(calls, host, method, p) {
  const main = host === MAIN;
  switch (method) {
    case "auth.test":
      return { ok: true, team_id: main ? "T0TEST" : "T0COMM", user_id: "U0ME", team: main ? "Acme" : "Acme Community" };
    case "client.counts":
      return { ok: true, ...counts[host] };
    case "users.prefs.get":
      return {
        ok: true,
        prefs: { muted_channels: "", all_notifications_prefs: JSON.stringify({ channels: main ? { C2: { muted: true } } : {} }) },
      };
    case "conversations.info":
      return channels[host][p.channel] ? { ok: true, channel: channels[host][p.channel] } : { ok: false, error: "channel_not_found" };
    case "users.info":
      return users[host][p.user] ? { ok: true, user: users[host][p.user] } : { ok: false, error: "user_not_found" };
    case "conversations.history":
      if ("oldest" in p) return { ok: false, error: "invalid_ts_oldest" };
      if (p.latest === T.savedTop) return { ok: true, messages: [{ ts: T.savedTop, user: "U0BOB", text: "remember the runbook" }] };
      if (p.latest === T.savedReply) return { ok: true, messages: [{ ts: T.savedParent, user: "U0BOB", text: "parent" }] };
      return { ok: true, messages: history[host][p.channel] || [], has_more: false };
    case "conversations.replies":
      return { ok: true, messages: [{ ts: T.savedReply, thread_ts: T.savedParent, user: "U0ALICE", text: "saved thread reply" }] };
    case "subscriptions.thread.getView":
      return {
        ok: true,
        total_unread_replies: 1,
        has_more: false,
        threads: [
          {
            root_msg: { channel: "C1", ts: T.root, thread_ts: T.root, user: "U0BOB", text: "root question", last_read: T.rootRead, latest_reply: T.reply, subscribed: true },
            unread_replies: [{ ts: T.reply, thread_ts: T.root, user: "U0ALICE", text: "thread answer" }],
          },
          {
            root_msg: { channel: "C9", ts: "1789980000.000100", thread_ts: "1789980000.000100", user: "U0BOB", text: "read thread", last_read: "1789980100.000100", latest_reply: "1789980100.000100", subscribed: true },
            latest_replies: [{ ts: "1789980100.000100", user: "U0ALICE", text: "already read" }],
          },
        ],
      };
    case "saved.list":
      if (!main) return { ok: true, saved_items: [], response_metadata: { next_cursor: "" } };
      return {
        ok: true,
        saved_items: [
          { item_type: "message", item_id: "C1", ts: T.savedTop, state: "in_progress", date_created: 1789000500, date_due: 0 },
          { item_type: "message", item_id: "C9", ts: T.savedReply, state: "in_progress", date_created: 1788000500, date_due: 0 },
          { item_type: "reminder", item_id: "Rm1", ts: "0", state: "in_progress", date_created: 1788000600 },
        ],
        response_metadata: { next_cursor: "" },
      };
    case "conversations.mark":
      return p.channel === "D1" ? { ok: false, error: "channel_not_found" } : { ok: true };
    case "subscriptions.thread.mark":
    case "saved.update":
      return { ok: true };
    default:
      calls.push({ method: `UNHANDLED ${method}`, p, host });
      return { ok: false, error: "unknown_method" };
  }
}

// Opens the inbox page with every Slack request answered by `answer`.
async function launch(answer) {
  const calls = [];
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "slack-inbox-"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    executablePath: process.env.CHROME,
    viewport: { width: 1200, height: 760 },
    args: ["--headless=new", `--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });

  await context.route("https://*.slack.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/ssb/redirect" || url.pathname === "/customize/emoji") {
      const token = TOKENS[url.host];
      const body = token ? `<script>var boot = {"api_token":"${token}"};</script>` : "<html>Sign in</html>";
      return route.fulfill({ contentType: "text/html", body });
    }
    const method = url.pathname.replace("/api/", "");
    const p = Object.fromEntries(new URLSearchParams(request.postData() || ""));
    calls.push({ method, p, host: url.host });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(await answer(calls, url.host, method, p)) });
  });

  const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && pageErrors.push(m.text()));
  await page.goto(`chrome-extension://${id}/inbox.html`);
  const close = async () => {
    assert.deepEqual(pageErrors, []);
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  };
  return { calls, context, worker, page, close };
}

async function testInbox() {
  const { calls, context, worker, page, close } = await launch(respond);

  // First run: no workspace, Settings opens, nothing is fetched
  await page.waitForSelector("#settings[open]");
  assert.equal(calls.length, 0);
  assert.equal(await page.locator("#list .empty").textContent(), "Add a workspace in Settings.");
  await page.fill("#ws", "acme, acme-community");
  await page.press("#ws", "Enter");

  const rows = page.locator("#list .row");
  const rowCount = (n) => page.waitForFunction((want) => document.querySelectorAll("#list .row").length === want, n);
  await rowCount(4);
  await page.waitForFunction(() => document.getElementById("n-saved").textContent === "2");
  const last = (method, host = MAIN) => calls.filter((c) => c.method === method && c.host === host).at(-1);
  const historyFor = (host, channel) => calls.filter((c) => c.method === "conversations.history" && c.host === host && c.p.channel === channel);

  // Each workspace uses its own session token
  assert.equal(await page.locator("#ws").isVisible(), false);
  await page.click("#settings-open");
  assert.equal(await page.inputValue("#ws"), "acme, acme-community");
  await page.click("#settings-cancel");
  assert.equal(await page.locator("#settings").isVisible(), false);
  assert.ok(calls.every((c) => c.p.token === TOKENS[c.host]), "every call carries its workspace token");
  assert.ok(calls.some((c) => c.host === COMMUNITY));
  assert.deepEqual(calls.filter((c) => c.method.startsWith("UNHANDLED")), []);

  // Unread window is computed locally; muted and archived channels are skipped
  assert.ok(!calls.some((c) => "oldest" in c.p), "no call sends oldest");
  assert.equal(historyFor(MAIN, "C2").length, 0, "muted channel is skipped");
  assert.equal(historyFor(MAIN, "C7").length, 0, "archived channel is skipped");
  assert.equal(await page.locator("#notice").isHidden(), true);

  // Inbox rows from both workspaces, newest first
  const keys = await rows.evaluateAll((els) => els.map((el) => el.dataset.key));
  assert.deepEqual(keys, [`acme/t:C1:${T.root}`, "acme-community/c:C1", "acme/c:C1", "acme/c:D1"]);
  const c1 = page.locator('[data-key="acme/c:C1"]');
  assert.equal(await c1.locator(".who").textContent(), "Alice, Bob");
  assert.equal(await c1.locator(".ws-chip").textContent(), "acme");
  assert.equal(await c1.locator(".label").textContent(), "#engineering");
  assert.equal(await c1.locator(".count").textContent(), "2");
  assert.equal(await c1.locator(".chip.hot").textContent(), "Mention");
  assert.match(await c1.locator(".snippet").textContent(), /ping @Bob see the doc <script>alert\(1\)<\/script>/);
  assert.equal(await c1.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/C1/${T.c1First}`);
  const d1 = page.locator('[data-key="acme/c:D1"]');
  assert.equal(await d1.locator(".who").textContent(), "Alice");
  assert.equal(await d1.locator(".label").textContent(), "Direct message");
  assert.equal(await d1.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/D1/${T.d1Latest}`);
  const help = page.locator('[data-key="acme-community/c:C1"]');
  assert.equal(await help.locator(".who").textContent(), "Carol");
  assert.equal(await help.locator(".ws-chip").textContent(), "acme-community");
  assert.equal(await help.locator(".label").textContent(), "#help");
  assert.equal(await help.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0COMM/C1/${T.help}`);
  const thread = page.locator(`[data-key="acme/t:C1:${T.root}"]`);
  assert.equal(await thread.locator(".chip:not(.ws-chip)").first().textContent(), "Thread");
  assert.equal(await thread.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/C1/thread/C1-${T.root}/${T.reply}`);
  assert.equal(await page.title(), "(4) Slack Inbox");
  assert.equal(await page.evaluate(() => chrome.action.getBadgeText({})), "4");

  // Open dropdown offers browser and desktop app for the row
  const menu = page.locator("#open-menu");
  assert.equal(await menu.isVisible(), false);
  await thread.locator(".row-head").hover();
  await thread.locator("button.caret").click();
  assert.deepEqual(await menu.locator(".menu-item").allTextContents(), ["Browser", "Desktop app"]);
  assert.deepEqual(
    await menu.locator(".menu-item").evaluateAll((els) => els.map((el) => el.getAttribute("href"))),
    [`https://app.slack.com/client/T0TEST/C1/thread/C1-${T.root}/${T.reply}`, `slack://channel?team=T0TEST&id=C1&message=${T.reply}&thread_ts=${T.root}`],
  );
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "open-menu-light.png") });
  await page.keyboard.press("Escape");
  assert.equal(await menu.isVisible(), false);
  await help.locator(".row-head").hover();
  await help.locator("button.caret").click();
  assert.equal(await menu.locator(".menu-item").nth(1).getAttribute("href"), `slack://channel?team=T0COMM&id=C1&message=${T.help}`);
  await help.locator("button.caret").click();
  assert.equal(await menu.isVisible(), false);
  assert.equal(await page.locator(".row.sel").count(), 0, "the dropdown does not select or expand rows");

  // Expand: rich text, no markup injection
  await c1.locator(".row-head").click();
  assert.equal(await c1.locator(".msg").count(), 2, "in Basic mode a click expands");
  assert.equal(await page.locator("#pane").isVisible(), false);
  assert.equal(await c1.locator(".msg-text a").getAttribute("href"), "https://example.com/doc");
  assert.equal(await c1.locator(".msg-text .mention").textContent(), "@Bob");
  assert.equal(await c1.locator(".msg-text script").count(), 0);
  await thread.locator(".row-head").click();
  assert.equal(await thread.locator(".msg.root .msg-text").textContent(), "root question");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "inbox-light.png") });

  // Basic mode has none of the Advanced features or keys
  for (const selector of ["#compose-open", "#goto-open", "#pane", "a.approve"]) assert.equal(await page.locator(selector).first().isVisible(), false, selector);
  assert.deepEqual(await page.locator(".keys div:visible dt").allTextContents(), ["j k", "Enter", "o", "O", "e", "1 2", "r"]);
  for (const key of ["p", "c", "n", "g", "u", "s"]) await page.keyboard.press(key);
  assert.equal(await page.locator("dialog[open]").count(), 0);
  assert.equal(await page.locator("#pane").isVisible(), false);
  assert.ok(!calls.some((c) => ["users.list", "saved.add", "conversations.mark"].includes(c.method)), "Advanced keys do nothing");

  // Keyboard: j selects, e marks read
  await page.keyboard.press("j");
  assert.equal(await page.locator(".row.sel").getAttribute("data-key"), "acme-community/c:C1");
  await page.keyboard.press("k");
  await page.keyboard.press("e");
  await rowCount(3);
  assert.deepEqual(last("subscriptions.thread.mark").p, { channel: "C1", thread_ts: T.root, ts: T.reply, read: "1", token: TOKENS[MAIN] });

  // Mark read goes to the row's workspace
  await c1.locator(".row-head").hover();
  await c1.locator("button.act").click();
  await rowCount(2);
  assert.deepEqual(last("conversations.mark").p, { channel: "C1", ts: T.c1Latest, token: TOKENS[MAIN] });
  await help.locator(".row-head").hover();
  await help.locator("button.act").click();
  await rowCount(1);
  assert.deepEqual(last("conversations.mark", COMMUNITY).p, { channel: "C1", ts: T.help, token: TOKENS[COMMUNITY] });
  assert.equal(await page.title(), "(1) Slack Inbox");

  // A refused mark restores the row and reports the Slack error
  await d1.locator(".row-head").hover();
  await d1.locator("button.act").click();
  await page.waitForSelector("#toast:not([hidden])");
  assert.equal(await page.locator("#toast").textContent(), "acme.slack.com returned channel_not_found for conversations.mark.");
  assert.equal(await rows.count(), 1);

  // A refresh keeps marked rows out
  await page.keyboard.press("r");
  await page.waitForFunction(() => document.getElementById("status").textContent.startsWith("Updated"));
  assert.equal(await rows.count(), 1);

  // Saved view
  await page.keyboard.press("2");
  assert.equal(await rows.count(), 2);
  const savedTop = page.locator(`[data-key="acme/s:C1:${T.savedTop}"]`);
  const savedReply = page.locator(`[data-key="acme/s:C9:${T.savedReply}"]`);
  assert.equal(await savedTop.locator(".who").textContent(), "Bob");
  assert.match(await savedTop.locator(".snippet").textContent(), /remember the runbook/);
  assert.equal(await savedTop.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/C1/${T.savedTop}`);
  assert.equal(await savedReply.locator(".label").textContent(), "#random");
  assert.match(await savedReply.locator(".snippet").textContent(), /saved thread reply/);
  assert.equal(await savedReply.locator("a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/C9/thread/C9-${T.savedParent}/${T.savedReply}`);
  await page.emulateMedia({ colorScheme: "dark" });
  await savedTop.locator(".row-head").click();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "saved-dark.png") });
  await savedTop.locator("button.act").click();
  await rowCount(1);
  assert.deepEqual(last("saved.update").p, { item_type: "message", item_id: "C1", ts: T.savedTop, mark: "completed", date_due: "0", token: TOKENS[MAIN] });

  // Open in Slack reuses an open Slack tab
  const slackTab = await context.newPage();
  await context.route("https://app.slack.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>Slack</title>" }));
  await slackTab.goto("https://app.slack.com/client/T0TEST/C1");
  await page.bringToFront();
  const tabsBefore = context.pages().length;
  await savedReply.locator(".row-head").hover();
  await savedReply.locator("button.caret").click();
  assert.equal(await menu.locator(".menu-item").nth(1).getAttribute("href"), `slack://channel?team=T0TEST&id=C9&message=${T.savedReply}&thread_ts=${T.savedParent}`);
  await menu.locator(".menu-item").first().click();
  assert.equal(await menu.isVisible(), false);
  await slackTab.waitForURL(`https://app.slack.com/client/T0TEST/C9/thread/C9-${T.savedParent}/${T.savedReply}`);
  assert.equal(context.pages().length, tabsBefore);

  // Toolbar button focuses the open inbox tab
  await worker.evaluate(() => chrome.action.onClicked.dispatch({}));
  await page.waitForFunction(() => document.visibilityState === "visible");
  assert.equal(context.pages().filter((p) => p.url().endsWith("/inbox.html")).length, 1);

  // A signed-out workspace reports its own error and leaves the other one working
  await page.click("#settings-open");
  await page.fill("#ws", "acme, signedout");
  await page.press("#ws", "Enter");
  assert.equal(await page.locator("#settings").isVisible(), false);
  await page.waitForSelector("#notice .notice-line.error");
  assert.match(await page.locator("#notice .notice-line.error").textContent(), /^Not signed in to signedout\.slack\.com in this browser\./);
  await rowCount(2);

  // Narrow layout has no horizontal scroll
  await page.click("#settings-open");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "settings-dark.png") });
  await page.fill("#ws", "acme acme-community.slack.com");
  assert.equal(await page.isChecked("#advanced"), false, "Basic mode is the default");
  await page.check("#advanced");
  await page.click('#ws-form button[type="submit"]');
  await page.click("#settings-open");
  assert.equal(await page.inputValue("#ws"), "acme, acme-community");
  assert.equal(await page.isChecked("#advanced"), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#goto-open").isVisible(), true, "Advanced mode shows its features");
  assert.equal(await page.evaluate(() => localStorage.getItem("si.advanced")), "1");
  await page.click('.nav-item[data-view="inbox"]');
  await rowCount(4);
  assert.equal(await page.locator("#notice").isHidden(), true);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "inbox-two-workspaces-dark.png") });
  await page.setViewportSize({ width: 420, height: 760 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll at 420px");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "inbox-narrow-dark.png") });

  await close();
}

// One workspace that keeps state: C1 has 70 read and 3 unread messages, D1 one unread, and one thread is unread.
function paneBackend() {
  const at = (n) => `${1790000000 + n}.000100`;
  const root = at(-5000);
  const backend = {
    at,
    root,
    posts: [],
    fail: null,
    gate: null,
    channels: {
      C1: [
        ...Array.from({ length: 70 }, (_, i) => ({ ts: at(i), user: "U0BOB", text: `old ${i}` })),
        { ts: at(100), user: "U0ALICE", text: "first unread" },
        { ts: at(101), user: "U0ALICE", text: "<b>bold</b> &lt;img src=x onerror=alert(1)&gt;" },
        { ts: at(102), user: "U0BOB", text: "last unread" },
      ],
      D1: [{ ts: at(90), user: "U0ALICE", text: "got a minute?" }],
    },
    thread: [
      { ts: root, thread_ts: root, user: "U0BOB", text: "root question" },
      ...Array.from({ length: 4 }, (_, i) => ({ ts: at(200 + i), thread_ts: root, user: "U0ALICE", text: `reply ${i}` })),
    ],
    read: { C1: at(69), D1: NEVER_READ, thread: at(202) },
  };
  const unread = (list, read) => list.filter((m) => Number(m.ts) > Number(read));
  const now = () => Math.max(...[...backend.channels.C1, ...backend.channels.D1, ...backend.thread].map((m) => Number(m.ts)));

  backend.answer = async (calls, host, method, p) => {
    const count = (id) => {
      const list = backend.channels[id];
      return { id, last_read: backend.read[id], latest: list.at(-1).ts, mention_count: 0, has_unreads: unread(list, backend.read[id]).length > 0 };
    };
    switch (method) {
      case "client.counts":
        return { ok: true, channels: [count("C1")], mpims: [], ims: [count("D1")], threads: { has_unreads: unread(backend.thread, backend.read.thread).length > 0 } };
      case "subscriptions.thread.getView":
        return { ok: true, threads: [{ root_msg: { ...backend.thread[0], channel: "C1", last_read: backend.read.thread }, unread_replies: unread(backend.thread, backend.read.thread) }] };
      case "conversations.history": {
        if ("oldest" in p) return { ok: false, error: "invalid_ts_oldest" };
        if (backend.historyError) return { ok: false, error: backend.historyError };
        const before = (backend.channels[p.channel] || []).filter((m) => !p.latest || Number(m.ts) < Number(p.latest) || (p.inclusive && m.ts === p.latest));
        const messages = before.slice(-Number(p.limit)).reverse();
        return { ok: true, messages, has_more: before.length > messages.length };
      }
      case "conversations.replies": {
        if (p.ts !== root) return respond(calls, host, method, p);
        // Two pages, to prove the pane follows the cursor.
        const second = p.cursor === "page2";
        return { ok: true, messages: second ? backend.thread.slice(3) : backend.thread.slice(0, 3), has_more: !second, response_metadata: { next_cursor: second ? "" : "page2" } };
      }
      case "chat.postMessage": {
        backend.posts.push(p);
        if (backend.gate) await backend.gate;
        if (backend.fail) return { ok: false, error: backend.fail };
        const ts = `${Math.floor(now()) + 10}.000100`;
        const message = { ts, user: "U0ME", text: p.text, ...(p.thread_ts && { thread_ts: p.thread_ts }) };
        (p.thread_ts ? backend.thread : backend.channels[p.channel]).push(message);
        return { ok: true, channel: p.channel, ts, message };
      }
      case "conversations.mark":
        backend.read[p.channel] = p.ts;
        return { ok: true };
      case "subscriptions.thread.mark":
        backend.read.thread = p.ts;
        return { ok: true };
      default:
        return respond(calls, host, method, p);
    }
  };
  return backend;
}

async function testPane() {
  const backend = paneBackend();
  const { at, root, posts } = backend;
  const { calls, page, close } = await launch(backend.answer);
  const shot = (name) => SHOTS && page.screenshot({ path: path.join(SHOTS, name) });
  const text = (selector) => page.locator(selector).textContent();
  const visible = (selector) => page.locator(selector).isVisible();
  const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 5000 });
  const paneTexts = () => page.locator("#pane-messages .msg-text").allTextContents();
  const hasMessage = (want) => until((w) => [...document.querySelectorAll("#pane-messages .msg-text")].some((el) => el.textContent === w), want);
  const settled = () => until(() => document.getElementById("pane-status").hidden && !document.getElementById("pane").hidden);
  const selected = () => page.locator("#list .row.sel").getAttribute("data-key");
  const refreshed = async () => {
    await page.click("#refresh");
    await until(() => !document.getElementById("refresh").disabled);
  };
  const last = (method) => calls.filter((c) => c.method === method).at(-1)?.p;
  const threadKey = `acme/t:C1:${root}`;

  await page.fill("#ws", "acme");
  await page.check("#advanced");
  await page.press("#ws", "Enter");
  await until(() => document.querySelectorAll("#list .row").length === 3);
  assert.equal(await visible("#pane"), false);

  // p opens the pane on the first row. Thread: root, full thread over two pages, positioned at the unread reply
  await page.keyboard.press("p");
  assert.equal(await visible("#pane"), true);
  assert.equal(await selected(), threadKey);
  await settled();
  assert.deepEqual(await paneTexts(), ["root question", "reply 0", "reply 1", "reply 2", "reply 3"]);
  assert.equal(await page.locator("#pane-messages .first-unread .msg-text").textContent(), "reply 3");
  assert.equal(await page.locator("#pane-messages .divider + .first-unread").count(), 1, "the Unread line is just above it");
  assert.equal(await page.locator("#pane-messages .divider").textContent(), "Unread");
  assert.equal(await text("#pane-title"), "acmeThread#engineering");
  assert.deepEqual(await page.locator("#pane-actions .act").allTextContents(), ["Open", "Mark read"]);
  assert.equal(await visible("#pane-earlier"), false);
  const listBox = await page.locator("main").boundingBox();
  const paneBox = await page.locator("#pane").boundingBox();
  assert.ok(listBox.y + listBox.height <= paneBox.y, "the pane is below the list");
  assert.equal(listBox.width, paneBox.width);
  await shot("pane-thread-light.png");

  // The arrow button shows the conversation a thread row belongs to
  assert.equal(await text("#pane-conv"), "\u2190 #engineering");
  await page.click("#pane-conv");
  assert.equal(await selected(), "acme/c:C1");
  await page.keyboard.press("k");
  assert.equal(await selected(), threadKey);

  // j moves the pane to the conversation: context, first unread, no markup injection
  await page.keyboard.press("j");
  assert.equal(await selected(), "acme/c:C1");
  await hasMessage("old 69");
  let texts = await paneTexts();
  assert.equal(texts.length, 50);
  assert.equal(texts[0], "old 23");
  assert.equal(await page.locator("#pane-messages .first-unread .msg-text").textContent(), "first unread");
  assert.ok(texts.includes("<b>bold</b> <img src=x onerror=alert(1)>"));
  assert.equal(await page.locator("#pane-messages img, #pane-messages b").count(), 0);
  const inView = (selector) =>
    page.evaluate((s) => {
      const box = document.querySelector(s).getBoundingClientRect();
      const outer = document.getElementById("pane-scroll").getBoundingClientRect();
      return box.top >= outer.top && box.bottom <= outer.bottom;
    }, selector);
  assert.equal(await inView("#pane-messages .first-unread"), true, "the pane opens at the first unread message");
  await shot("pane-channel-light.png");

  // Earlier messages load above and the view holds its place
  assert.equal(await text("#pane-earlier"), "Load earlier messages");
  const top = () => page.evaluate(() => document.querySelector(".first-unread").getBoundingClientRect().top - document.getElementById("pane-scroll").getBoundingClientRect().top);
  await page.evaluate(() => (document.getElementById("pane-scroll").scrollTop = 0));
  const before = await top();
  await page.evaluate(() => document.getElementById("pane-earlier").click());
  await hasMessage("old 0");
  texts = await paneTexts();
  assert.equal(texts.length, 73);
  assert.equal(new Set(texts).size, 73, "no message is repeated");
  assert.equal(last("conversations.history").latest, at(23));
  assert.equal(await visible("#pane-earlier"), false);
  // The button above the messages is gone, so allow its height.
  assert.ok(Math.abs((await top()) - before) < 50, "the view does not jump");

  // Enter still expands inline
  await page.keyboard.press("Enter");
  assert.equal(await page.locator('[data-key="acme/c:C1"] .row-body .msg').count(), 3);
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".row-body").count(), 0);

  // c focuses the reply box, shortcuts are ignored there, Shift+Enter adds a line
  await page.keyboard.press("c");
  const focused = () => page.evaluate(() => document.activeElement.id);
  assert.equal(await focused(), "reply-text");
  assert.equal(await page.getAttribute("#reply-text", "placeholder"), "Message #engineering");
  await page.keyboard.type("jkeop12rc <!channel> & *x*");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("  second line");
  const draft = "jkeop12rc <!channel> & *x*\n  second line";
  assert.equal(await page.inputValue("#reply-text"), draft);
  assert.equal(await selected(), "acme/c:C1");
  assert.equal(posts.length, 0);

  // Esc leaves the box first, then closes the pane. The draft survives closing and moving
  await page.keyboard.press("Escape");
  assert.notEqual(await focused(), "reply-text");
  assert.equal(await visible("#pane"), true);
  await page.keyboard.press("Escape");
  assert.equal(await visible("#pane"), false);
  await page.keyboard.press("p");
  assert.equal(await visible("#pane"), true);
  await page.keyboard.press("Escape");
  await page.keyboard.press("j");
  assert.equal(await visible("#pane"), true, "moving the selection opens the pane");
  assert.equal(await selected(), "acme/c:D1");
  assert.equal(await page.inputValue("#reply-text"), "");
  assert.equal(await text("#pane-title"), "acmeDirect message with Alice");
  await page.keyboard.press("k");
  assert.equal(await page.inputValue("#reply-text"), draft);

  // A failed send keeps the text and reports the Slack error
  backend.fail = "restricted_action";
  await page.keyboard.press("c");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#toast:not([hidden])");
  assert.equal(await text("#toast"), "acme.slack.com returned restricted_action for chat.postMessage.");
  assert.equal(await page.inputValue("#reply-text"), draft);
  assert.equal(await focused(), "reply-text");
  assert.equal(posts.length, 1);
  const toastBox = await page.locator("#toast").boundingBox();
  assert.ok(toastBox.y + toastBox.height <= (await page.locator("#reply").boundingBox()).y, "the toast does not cover the reply box");
  await shot("pane-send-failed-light.png");
  backend.fail = null;

  // A second Enter during a send does not post twice. Channel reply: no thread_ts, only markup characters escaped
  let release;
  backend.gate = new Promise((resolve) => (release = resolve));
  await page.keyboard.press("Enter");
  await until(() => document.getElementById("reply-send").textContent === "Sending");
  await page.keyboard.press("Enter");
  release();
  backend.gate = null;
  await hasMessage(draft);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], {
    channel: "C1",
    text: "jkeop12rc &lt;!channel&gt; &amp; *x*\n  second line",
    mrkdwn: "false",
    token: TOKENS[MAIN],
  });
  assert.equal(await page.inputValue("#reply-text"), "");
  assert.equal(await page.locator("#pane-messages .msg").last().locator(".msg-name").textContent(), "Me");
  await shot("pane-sent-light.png");

  // A plain Send marks nothing and leaves the row as it was, also after a refresh
  await refreshed();
  assert.equal(last("conversations.mark"), undefined);
  const c1 = page.locator('[data-key="acme/c:C1"]');
  assert.equal(await c1.locator(".who").textContent(), "Bob, Alice");
  assert.equal(await c1.locator(".count").textContent(), "3");
  assert.equal((await paneTexts()).filter((t) => t === draft).length, 1);

  // A refresh brings new messages into the open pane and keeps the draft and focus
  await page.fill("#reply-text", "half written");
  backend.channels.C1.push({ ts: at(400), user: "U0BOB", text: "new while open" });
  await page.evaluate(() => document.getElementById("refresh").click());
  await hasMessage("new while open");
  assert.equal(await page.inputValue("#reply-text"), "half written");
  assert.equal(await focused(), "reply-text");

  // Send and mark read does not mark a message that arrived unseen
  backend.channels.C1.push({ ts: at(401), user: "U0ALICE", text: "arrived unseen" });
  await page.click("#reply-done");
  await until(() => document.querySelector('[data-key="acme/c:C1"] .snippet')?.textContent.includes("arrived unseen"));
  assert.deepEqual(last("conversations.mark"), { channel: "C1", ts: at(400), token: TOKENS[MAIN] });

  // Thread reply goes to the thread. Send and mark read removes the row for good
  await page.locator(`[data-key="${threadKey}"] .row-head`).click();
  await settled();
  assert.equal(await page.getAttribute("#reply-text", "placeholder"), "Reply in thread in #engineering");
  await page.fill("#reply-text", "in the thread");
  assert.equal(await text("#reply-done"), "Send and mark read");
  await page.click("#reply-done");
  await page.locator(`[data-key="${threadKey}"]`).waitFor({ state: "detached" });
  assert.deepEqual(posts.at(-1), { channel: "C1", text: "in the thread", mrkdwn: "false", thread_ts: root, token: TOKENS[MAIN] });
  await until(() => !document.querySelector(".row.sel")?.dataset.key.includes("/t:"));
  for (let i = 0; i < 50 && backend.read.thread !== backend.thread.at(-1).ts; i += 1) await page.waitForTimeout(20);
  assert.equal(last("subscriptions.thread.mark").ts, backend.thread.at(-1).ts);
  await refreshed();
  assert.equal(await page.locator(`[data-key="${threadKey}"]`).count(), 0);

  // A row read elsewhere leaves the list, and the pane keeps it while a reply is being written
  await page.locator('[data-key="acme/c:D1"] .row-head').click();
  await settled();
  await page.fill("#reply-text", "still writing");
  backend.read.D1 = at(90);
  await refreshed();
  assert.equal(await page.locator('[data-key="acme/c:D1"]').count(), 0);
  assert.equal(await text("#pane-title"), "acmeDirect message with Alice");
  assert.equal(await page.inputValue("#reply-text"), "still writing");

  // Saved: the message with context. A saved thread reply answers in its thread
  await page.click('.nav-item[data-view="saved"]');
  assert.equal(await visible("#pane"), false);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await settled();
  assert.equal(await selected(), `acme/s:C9:${T.savedReply}`);
  assert.equal(await text("#reply-done"), "Send and complete");
  assert.equal(await page.locator("#pane-messages .msg.target .msg-text").textContent(), "saved thread reply");
  await page.fill("#reply-text", "answer");
  await page.click("#reply-send");
  await hasMessage("answer");
  assert.equal(posts.at(-1).thread_ts, T.savedParent);

  // Context that fails to load reports why and can be retried
  backend.historyError = "ratelimited_test";
  backend.channels.C1.push({ ts: at(900), user: "U0BOB", text: "after the error" });
  await page.click('.nav-item[data-view="inbox"]');
  await page.locator('[data-key="acme/c:C1"] .row-head').click();
  await until(() => document.getElementById("pane-status").textContent.includes("ratelimited_test"));
  assert.equal(await text("#pane-earlier"), "Try again");
  assert.match(await text("#toast"), /ratelimited_test/);
  backend.historyError = null;
  await page.click("#pane-earlier");
  await hasMessage("after the error");
  assert.equal(await visible("#pane-status"), false);
  assert.equal(await inView("#pane-messages .first-unread"), true);

  // Middle and narrow widths
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("pane-channel-dark.png");
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  await page.setViewportSize({ width: 800, height: 700 });
  assert.equal(await fits(), true);
  assert.equal(await visible("#list"), true);
  await shot("pane-800-dark.png");
  await page.setViewportSize({ width: 420, height: 760 });
  assert.equal(await fits(), true);
  assert.equal(await visible("#list"), false);
  assert.ok((await page.locator("#pane").boundingBox()).width > 380);
  await shot("pane-narrow-dark.png");
  await page.getByRole("button", { name: "Back to list" }).click();
  assert.equal(await visible("#pane"), false);
  assert.equal(await visible("#list"), true);

  // A click opens the pane without a keyboard
  await page.locator('[data-key="acme/c:C1"] .row-head').click();
  assert.equal(await visible("#pane"), true);
  assert.equal(await page.locator(".row-body").count(), 0);

  assert.ok(calls.every((c) => c.host === MAIN));
  await close();
}

async function testCompose() {
  const posts = [];
  let fail = null;
  let listError = null;
  let openError = null;
  let threadMessages = [];
  const person = (id, name, display, real, extra) => ({ id, name, real_name: real, profile: { display_name: display }, ...extra });
  const { calls, page, close } = await launch((log, host, method, p) => {
    const main = host === MAIN;
    if (method === "conversations.history" && !main) {
      return { ok: true, messages: [{ ts: T.help, user: "U0CAROL", text: ":approval-please: https://github.com/acme/api/pull/21" }], has_more: false };
    }
    switch (method) {
      case "users.list":
        if (listError && !main) return { ok: false, error: listError };
        if (!main) return { ok: true, members: [person("U0CAROL", "carol", "Carol", "Carol Example")] };
        if (p.cursor) return { ok: true, members: [person("U0ENG", "engel", "Engel", "Engel Example")], response_metadata: { next_cursor: "" } };
        return {
          ok: true,
          members: [
            person("U0ALICE", "alice", "Alice", "Alice Example"),
            person("U0GONE", "engone", "Engone", "", { deleted: true }),
            person("U0BOT", "engbot", "Engbot", "", { is_bot: true }),
          ],
          response_metadata: { next_cursor: "more" },
        };
      case "users.conversations":
        if (!main) return { ok: true, channels: [{ id: "C1", name: "help" }] };
        return { ok: true, channels: [{ id: "C1", name: "engineering" }, { id: "G1", name: "mpdm-alice--bob-1", is_mpim: true }] };
      case "saved.list":
        return { ok: true, saved_items: main ? [{ item_type: "message", item_id: "C9", ts: "1787000000.000100", state: "in_progress", date_created: 1787000500 }] : [] };
      case "conversations.replies":
        if (p.ts !== threadMessages[0]?.ts) return respond(log, host, method, p);
        return { ok: true, messages: threadMessages };
      case "bots.info":
        return p.bot === "B0CI" ? { ok: true, bot: { id: "B0CI", name: "CI Bot" } } : { ok: false, error: "bot_not_found" };
      case "conversations.open":
        if (openError) return { ok: false, error: openError };
        return { ok: true, channel: { id: `D-${p.users}` } };
      case "chat.postMessage":
        posts.push({ host, ...p });
        if (fail) return { ok: false, error: fail };
        return { ok: true, ts: "1790000900.000100", message: { ts: "1790000900.000100", user: "U0ME", text: p.text } };
      default:
        return respond(log, host, method, p);
    }
  });
  const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 5000 });
  const options = () => page.locator("#compose-options .option .label").allTextContents();
  const focused = () => page.evaluate(() => document.activeElement.id);
  const loaded = () => until(() => !["compose-status", "goto-status"].some((id) => document.getElementById(id).textContent.startsWith("Loading")));
  const isOpen = () => page.locator("#compose").isVisible();

  await page.fill("#ws", "acme, acme-community");
  await page.check("#advanced");
  await page.press("#ws", "Enter");
  await until(() => document.querySelectorAll("#list .row").length === 4);
  assert.ok(!calls.some((c) => c.method === "users.list"), "the directory loads only when needed");

  // n opens the dialog, the search covers people and channels, skips deleted users and bots, and follows pages
  await page.keyboard.press("n");
  assert.equal(await focused(), "compose-to");
  assert.equal(await page.inputValue("#compose-to"), "");
  await loaded();
  await page.keyboard.type("eng");
  assert.deepEqual(await options(), ["#engineering", "Engel"]);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "compose-light.png") });

  // Without a choice nothing is sent
  await page.fill("#compose-text", "hello");
  await page.press("#compose-text", "Enter");
  assert.equal(await page.locator("#compose-error").textContent(), "Choose a person or channel from the list.");
  assert.equal(posts.length, 0);

  // Channel: arrow keys and Enter choose it. A failed send keeps everything, and Esc keeps the text too
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.locator('.option[aria-selected="true"] .label').textContent(), "Engel");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "compose-text");
  assert.equal(await page.inputValue("#compose-to"), "#engineering (acme)");
  await page.fill("#compose-text", "a <b> & *c*");
  fail = "restricted_action";
  await page.keyboard.press("Enter");
  await page.waitForSelector("#compose-error:not([hidden])");
  assert.equal(await page.locator("#compose-error").textContent(), "acme.slack.com returned restricted_action for chat.postMessage.");
  fail = null;
  await page.keyboard.press("Escape");
  assert.equal(await isOpen(), false);
  await page.keyboard.press("n");
  assert.equal(await page.inputValue("#compose-text"), "a <b> & *c*");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#toast:not([hidden])");
  assert.equal(await page.locator("#toast").textContent(), "Sent to #engineering.");
  assert.equal(await isOpen(), false);
  assert.deepEqual(posts.at(-1), { host: MAIN, channel: "C1", text: "a &lt;b&gt; &amp; *c*", mrkdwn: "false", token: TOKENS[MAIN] });
  assert.equal(posts.length, 2);
  assert.ok(!calls.some((c) => c.method === "conversations.open"));

  // Person in the other workspace: the direct message is opened there, then posted to
  await page.click("#compose-open");
  assert.equal(await page.inputValue("#compose-text"), "");
  await loaded();
  await page.keyboard.type("carol");
  await page.locator("#compose-options .option").first().click();
  await page.keyboard.type("hi");
  await page.click("#compose-send");
  await until(() => document.getElementById("toast").textContent === "Sent to Carol.");
  assert.deepEqual(posts.at(-1), { host: COMMUNITY, channel: "D-U0CAROL", text: "hi", mrkdwn: "false", token: TOKENS[COMMUNITY] });
  assert.equal(calls.filter((c) => c.method === "users.list").length, 3, "the directory is cached");

  // Editing the recipient drops the choice. Cancel discards the text
  await page.keyboard.press("n");
  await loaded();
  await page.keyboard.type("alice");
  assert.deepEqual(await options(), ["Alice", "alice, bob"]);
  await page.keyboard.press("Enter");
  await page.keyboard.type("x");
  await page.focus("#compose-to");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.press("#compose-text", "Enter");
  assert.equal(posts.length, 3);
  await page.click("#compose-cancel");
  await page.keyboard.press("n");
  assert.equal(await page.inputValue("#compose-text"), "");
  assert.equal(await page.inputValue("#compose-to"), "");
  await page.keyboard.press("Escape");

  // g opens a conversation without unread messages in the pane
  const chat = [{ ts: "1790000010.000100", user: "U0ALICE", text: "older chat :smile:", reactions: [{ name: "smile", users: ["U0ME", "U0BOB"], count: 2 }, { name: "wave::skin-tone-2", users: ["U0BOB"], count: 1 }] }];
  chat.unshift({
    ts: "1790000011.000100",
    user: "U0ALICE",
    text: "see <https://example.com/a?x=1&amp;y=2>",
    files: [
      { id: "F1", name: "q3.pdf", title: "Q3 <b>report</b> &amp; notes", url_private: "https://files.slack.com/files-pri/T0-F1/q3.pdf", permalink: "https://acme.slack.com/files/U/F1/q3.pdf" },
      { id: "F2", name: "bad.txt", url_private: "javascript:alert(1)" },
      { id: "F3", mode: "tombstone" },
    ],
    attachments: [
      { title: "Preview of the same link", from_url: "https://example.com/a?x=1&y=2" },
      { title: "Build 42", title_link: "https://ci.example.com/42", fallback: "Build 42" },
    ],
  });
  chat.unshift({ ts: "1790000012.000100", user: "U0ALICE", text: "", files: [{ id: "F4", name: "photo.png", permalink: "https://acme.slack.com/files/U/F4/photo.png" }] });
  chat.push(
    { ts: "1790000003.000100", subtype: "bot_message", bot_id: "B0GONE", text: "from a removed app" },
    { ts: "1790000002.000100", subtype: "bot_message", bot_id: "B0CI", text: "build failed" },
    { ts: "1790000001.000100", subtype: "bot_message", bot_id: "B0CI", text: "build passed" },
  );
  chat.push(
    { ts: "1790000000.900100", user: "U0ALICE", text: ":approval-please: <https://github.com/acme/api/pull/12/files|the fix> and <https://github.com/acme/web.app/pull/7> <https://github.com/acme/api/pull/12>" },
    { ts: "1790000000.800100", user: "U0ALICE", text: "no request <https://github.com/acme/api/pull/13>" },
    { ts: "1790000000.700100", user: "U0ALICE", text: ":approval-please: <https://github.com.evil.example/acme/api/pull/14>" },
  );
  const start = "1790000000.600100";
  threadMessages = [
    { ts: start, thread_ts: start, reply_count: 2, user: "U0ALICE", text: "thread start" },
    { ts: "1790000000.610100", thread_ts: start, user: "U0BOB", text: "first answer" },
    { ts: "1790000000.620100", thread_ts: start, user: "U0ALICE", text: "second answer" },
  ];
  chat.push(threadMessages[0]);
  history[MAIN]["D-U0ALICE"] = chat;
  history[MAIN].G1 = [];
  const has = (want) => until((w) => [...document.querySelectorAll("#pane-messages .msg-text")].some((el) => el.textContent === w), want);
  const refreshed = async () => {
    await page.click("#refresh");
    await until(() => !document.getElementById("refresh").disabled);
  };
  await page.locator('[data-key="acme-community/c:C1"] .row-head').click();
  await page.waitForSelector("#pane-messages a.approve");
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "approve-light.png") });
  await page.keyboard.press("2");
  assert.equal(await page.locator("#list .row .who").textContent(), "", "a saved message that is gone names no sender");
  assert.match(await page.locator("#list .row .snippet").textContent(), /Message unavailable\./);
  await page.keyboard.press("g");
  assert.equal(await focused(), "goto-to");
  await loaded();
  await page.keyboard.type("alice");
  assert.deepEqual(await page.locator("#goto-options .option .label").allTextContents(), ["Alice", "alice, bob"]);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "goto-light.png") });
  await page.keyboard.press("Enter");
  await has("older chat :smile:");
  assert.equal(await page.locator("#goto").isVisible(), false);
  assert.equal(await focused(), "reply-text", "the cursor is in the reply box");
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).caretAnimation), "manual", "the cursor does not blink");
  assert.equal(await page.inputValue("#reply-text"), "");
  assert.equal(await page.locator("#pane-title").textContent(), "acmeDirect message with Alice");
  assert.equal(await page.locator("#pane-actions a.act").getAttribute("href"), "https://app.slack.com/client/T0TEST/D-U0ALICE");
  assert.equal(await page.locator("#list .row").count(), 4, "the list shows the inbox and gains no row");
  assert.equal(posts.length, 3, "opening sends nothing");

  // Messages that carry only a bot ID get the bot's name, looked up once
  assert.deepEqual((await page.locator("#pane-messages .msg-name").allTextContents()).slice(4, 8), ["CI Bot", "CI Bot", "App", "Alice"]);
  assert.equal(calls.filter((c) => c.method === "bots.info" && c.p.bot === "B0CI").length, 1);

  // Only the emoji with a real GitHub pull request URL gives an Approve link, one per pull request
  const approve = (scope) => page.locator(`${scope} a.approve`).evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute("href")]));
  assert.deepEqual(await approve("#pane-messages"), [
    ["Approve acme/api#12", "https://github.com/acme/api/pull/12/files#slack-inbox-review"],
    ["Approve acme/web.app#7", "https://github.com/acme/web.app/pull/7/files#slack-inbox-review"],
  ]);
  assert.deepEqual(await approve('[data-key="acme-community/c:C1"]'), [["Approve", "https://github.com/acme/api/pull/21/files#slack-inbox-review"]]);
  assert.equal(await page.locator("#list a.approve").count(), 1);

  // Emoji are shown by name, in the text and as reactions
  assert.deepEqual(await page.locator("#pane-messages .reactions .chip").allTextContents(), [":smile: 2", ":wave::skin-tone-2:"]);

  // Files and attachments are links, with or without message text. Previews of a link in the text are left out
  const links = await page.locator("#pane-messages .attachment").evaluateAll((els) => els.map((el) => [el.textContent, el.getAttribute("href")]));
  assert.deepEqual(links, [
    ["Q3 <b>report</b> & notes", "https://files.slack.com/files-pri/T0-F1/q3.pdf"],
    ["bad.txt (unavailable)", null],
    ["File (unavailable)", null],
    ["Build 42", "https://ci.example.com/42"],
    ["photo.png", "https://acme.slack.com/files/U/F4/photo.png"],
  ]);
  assert.equal(await page.locator("#pane-messages .msg").last().locator(".msg-text").count(), 0, "a file name is not repeated as text");
  assert.equal(await page.locator("#pane-messages .attachments b").count(), 0);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "goto-pane-light.png") });

  // A message with replies opens its thread in the pane. Esc returns to the same place in the conversation
  assert.deepEqual(await page.locator("#pane-messages .thread-link").allTextContents(), ["2 replies"]);
  if (SHOTS) await page.locator(".thread-link").scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "replies-light.png") });
  await page.evaluate(() => (document.getElementById("pane-scroll").scrollTop = 40));
  await page.evaluate(() => document.querySelector(".thread-link").click());
  await has("second answer");
  assert.deepEqual(await page.locator("#pane-messages .msg-text").allTextContents(), ["thread start", "first answer", "second answer"]);
  assert.equal(await page.locator("#pane-title").textContent(), "acmeThreadAlice");
  assert.equal(await page.locator("#pane-messages .thread-link").count(), 0);
  assert.equal(await page.locator("#pane-actions a.act").getAttribute("href"), `https://app.slack.com/client/T0TEST/D-U0ALICE/thread/D-U0ALICE-${start}/${start}`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "opened-thread-light.png") });
  await page.fill("#reply-text", "threaded");
  await page.press("#reply-text", "Enter");
  await has("threaded");
  assert.deepEqual([posts.at(-1).channel, posts.at(-1).thread_ts], ["D-U0ALICE", start]);
  threadMessages[0].reply_count = 3;
  await refreshed();
  await page.keyboard.press("Escape");
  await has("older chat :smile:");
  assert.equal(await page.evaluate(() => document.getElementById("pane-scroll").scrollTop), 40);
  await until(() => document.querySelector(".thread-link")?.textContent === "3 replies");
  assert.equal(await page.locator("#pane-title").textContent(), "acmeDirect message with Alice");

  // Marking the thread read returns to the conversation too
  await page.evaluate(() => document.querySelector(".thread-link").click());
  await has("second answer");
  await page.keyboard.press("e");
  await has("older chat :smile:");
  assert.equal(calls.filter((c) => c.method === "subscriptions.thread.mark").at(-1).p.thread_ts, start);

  // It takes replies, updates on refresh, survives Esc and p, and marks up to what was shown
  await page.keyboard.press("c");
  await page.keyboard.type("reply here");
  await page.keyboard.press("Enter");
  await has("reply here");
  assert.equal(posts.at(-1).channel, "D-U0ALICE");
  assert.ok(!("thread_ts" in posts.at(-1)));
  chat.unshift({ ts: "1790000950.000100", user: "U0ALICE", text: "answer back" });
  await refreshed();
  await has("answer back");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#pane").isVisible(), false);
  await page.keyboard.press("p");
  assert.equal(await page.locator("#pane-title").textContent(), "acmeDirect message with Alice");
  await page.keyboard.press("e");
  assert.equal(await page.locator("#pane").isVisible(), false);
  const mark = () => calls.filter((c) => c.method === "conversations.mark").at(-1)?.p;
  for (let i = 0; i < 50 && !mark(); i += 1) await page.waitForTimeout(20);
  assert.equal(mark().ts, "1790000950.000100");

  // An empty conversation has nothing to mark
  const marks = () => calls.filter((c) => c.method === "conversations.mark").length;
  const marked = marks();
  await page.keyboard.press("g");
  await loaded();
  await page.keyboard.type("bob");
  await page.keyboard.press("Enter");
  await until(() => document.getElementById("pane-messages").textContent === "No messages.");
  await page.keyboard.press("Escape");
  await page.keyboard.press("e");
  await refreshed();
  assert.equal(marks(), marked);

  // A conversation that has an inbox row uses that row
  await page.keyboard.press("g");
  await loaded();
  await page.keyboard.type("#engineering");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".row.sel").getAttribute("data-key"), "acme/c:C1");
  await page.waitForSelector("#pane-messages .first-unread");
  assert.equal(await focused(), "reply-text");
  await page.keyboard.press("Escape");

  // A direct message Slack refuses to open is reported in the dialog
  openError = "user_disabled";
  await page.keyboard.press("g");
  await loaded();
  await page.keyboard.type("engel");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#goto-error:not([hidden])");
  assert.equal(await page.locator("#goto-error").textContent(), "acme.slack.com returned user_disabled for conversations.open.");
  await page.keyboard.press("Escape");

  // One workspace failing to list leaves the other searchable
  listError = "enterprise_is_restricted";
  await page.reload();
  await until(() => document.querySelectorAll("#list .row").length === 4);
  await page.setViewportSize({ width: 420, height: 760 });
  await page.click("#compose-open");
  await loaded();
  assert.match(await page.locator("#compose-status").textContent(), /acme-community\.slack\.com returned enterprise_is_restricted for users\.list/);
  await page.keyboard.type("al");
  assert.deepEqual(await options(), ["Alice", "alice, bob"]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "compose-narrow.png") });
  await close();
}

async function testTriage() {
  const backend = paneBackend();
  const { at, root, posts } = backend;
  const saved = [];
  let refuse = null;
  const person = (id, name, display, real) => ({ id, name, real_name: real, profile: { display_name: display } });
  const { calls, page, close } = await launch((log, host, method, p) => {
    if (method === refuse) return { ok: false, error: "refused_test" };
    switch (method) {
      case "users.list":
        return {
          ok: true,
          members: [person("U0ALICE", "alice", "Alice", "Alice Example"), person("U0SAM1", "sam.one", "Sam", "Sam One"), person("U0SAM2", "sam.two", "Sam", "Sam Two")],
        };
      case "users.conversations":
        return { ok: true, channels: [] };
      case "saved.add":
        saved.push(p);
        return { ok: true };
      case "saved.list":
        return { ok: true, saved_items: saved.map((s) => ({ item_type: "message", item_id: s.item_id, ts: s.ts, state: s.state || "in_progress", date_created: 1790000999 })) };
      case "saved.update":
        saved.find((s) => s.ts === p.ts).state = p.mark === "completed" ? "completed" : "in_progress";
        return { ok: true };
      case "reactions.add":
      case "reactions.remove": {
        const on = method === "reactions.add";
        backend.channels[p.channel].find((m) => m.ts === p.timestamp).reactions = on ? [{ name: p.name, users: ["U0ME"], count: 1 }] : [];
        return { ok: true };
      }
      default:
        return backend.answer(log, host, method, p);
    }
  });
  const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 5000 });
  const rowCount = (n) => until((want) => document.querySelectorAll("#list .row").length === want, n);
  const has = (want) => until((w) => [...document.querySelectorAll("#pane-messages .msg-text")].some((el) => el.textContent === w), want);
  const selected = () => page.locator("#list .row.sel").getAttribute("data-key");
  const last = (method) => calls.filter((c) => c.method === method).at(-1)?.p;
  const toast = (want) => until((w) => !document.getElementById("toast").hidden && document.getElementById("toast").textContent === w, want);
  const c1 = page.locator('[data-key="acme/c:C1"]');
  const suggested = (n) => until((want) => document.querySelectorAll("#reply-people .option").length === want, n);

  await page.fill("#ws", "acme");
  await page.check("#advanced");
  await page.press("#ws", "Enter");
  await rowCount(3);
  assert.deepEqual(await page.locator(".nav-item kbd").allTextContents(), ["1", "2"]);

  // Mentions: only a picked name becomes one. Escape closes the list before it leaves the box
  await c1.locator(".row-head").click();
  await has("old 69");
  await page.keyboard.press("c");
  await page.keyboard.type("hi @ali");
  await suggested(1);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "mention-light.png") });
  await page.keyboard.press("Escape");
  await suggested(0);
  assert.equal(await page.evaluate(() => document.activeElement.id), "reply-text");
  await page.keyboard.type("c");
  await suggested(1);
  await page.keyboard.press("Enter");
  await until(() => document.getElementById("reply-text").value === "hi @Alice ");
  assert.equal(posts.length, 0, "Enter picks the person and does not send");
  await page.keyboard.type("& @bob see https://example.com/x. ok @sam");
  await suggested(2);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await until(() => document.getElementById("reply-text").value.endsWith("@sam.two "));
  await page.keyboard.press("Enter");
  await has("hi @Alice & @bob see https://example.com/x. ok @sam.two ".replace("@sam.two", "@U0SAM2"));
  assert.equal(posts[0].text, "hi <@U0ALICE> &amp; @bob see https://example.com/x. ok <@U0SAM2> ");
  assert.deepEqual(JSON.parse(posts[0].blocks), [
    {
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "hi " },
            { type: "user", user_id: "U0ALICE" },
            { type: "text", text: " & @bob see " },
            { type: "link", url: "https://example.com/x" },
            { type: "text", text: ". ok " },
            { type: "user", user_id: "U0SAM2" },
            { type: "text", text: " " },
          ],
        },
      ],
    },
  ]);

  // Without a mention the message has no blocks
  await page.keyboard.type("Alice@Alice @Alicent");
  await page.keyboard.press("Escape");
  await page.keyboard.press("c");
  await page.keyboard.press("Enter");
  await has("Alice@Alice @Alicent");
  assert.ok(!("blocks" in posts[1]));
  await page.keyboard.press("Escape");

  // React from the menu, by name, and by clicking a reaction
  const message = page.locator("#pane-messages .msg", { hasText: "first unread" });
  await message.hover();
  await message.getByRole("button", { name: "React" }).click();
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "react-light.png") });
  await page.keyboard.type(":Eyes:");
  await page.keyboard.press("Enter");
  await message.locator(".chip.mine").waitFor();
  assert.equal(await message.locator(".chip").textContent(), ":eyes:");
  assert.deepEqual(last("reactions.add"), { channel: "C1", timestamp: at(100), name: "eyes", token: TOKENS[MAIN] });
  await message.locator(".chip").click();
  await message.locator(".chip").waitFor({ state: "detached" });
  assert.equal(last("reactions.remove").name, "eyes");
  refuse = "reactions.add";
  await message.hover();
  await message.getByRole("button", { name: "React" }).click();
  await page.getByRole("button", { name: ":tada:" }).click();
  await toast("acme.slack.com returned refused_test for reactions.add.");
  assert.equal(await message.locator(".chip").count(), 0);
  refuse = null;

  // Reply in thread works on a message without replies
  await message.hover();
  await message.getByRole("button", { name: "Reply in thread" }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "reply-text");
  await page.keyboard.type("new thread");
  await page.keyboard.press("Enter");
  await has("new thread");
  assert.deepEqual([posts.at(-1).channel, posts.at(-1).thread_ts], ["C1", at(100)]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await has("first unread");

  // Save the row's latest message, or one message. The row stays
  await page.keyboard.press("s");
  await until(() => document.getElementById("n-saved").textContent === "1");
  assert.equal(last("saved.add").ts, at(102));
  assert.equal(last("saved.add").item_id, "C1");
  await message.hover();
  await message.getByRole("button", { name: "Save" }).click();
  await until(() => document.getElementById("n-saved").textContent === "2");
  assert.equal(last("saved.add").ts, at(100));
  assert.equal(await page.locator("#list .row").count(), 3);

  // Undo brings rows back in reverse order, for a conversation and a thread, and keeps them after the refresh
  await page.keyboard.press("e");
  await rowCount(2);
  await page.locator(`[data-key="acme/t:C1:${root}"] .row-head`).click();
  await page.keyboard.press("e");
  await rowCount(1);
  await page.keyboard.press("u");
  await rowCount(2);
  assert.equal(await selected(), `acme/t:C1:${root}`);
  assert.deepEqual(last("subscriptions.thread.mark"), { channel: "C1", thread_ts: root, ts: "1790000203.000099", read: "0", token: TOKENS[MAIN] });
  await page.keyboard.press("u");
  await rowCount(3);
  assert.equal(await selected(), "acme/c:C1");
  assert.equal(last("conversations.mark").ts, at(69));
  await until(() => !document.getElementById("refresh").disabled);
  await page.click("#refresh");
  await until(() => !document.getElementById("refresh").disabled);
  assert.equal(await page.locator("#list .row").count(), 3);
  await page.keyboard.press("u");
  await toast("Nothing to undo.");

  // Undo of Complete
  await page.keyboard.press("2");
  await rowCount(2);
  await page.keyboard.press("j");
  await page.keyboard.press("e");
  await rowCount(1);
  await page.keyboard.press("u");
  await rowCount(2);
  assert.equal(last("saved.update").mark, "uncompleted");

  await page.setViewportSize({ width: 420, height: 760 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "sidebar-narrow.png") });
  await close();
}

// A stand-in for GitHub's review popup, with the attributes its page uses. The button answers only after `delay`.
function pullRequestPage({ delay = 0, author = false, draft = "comment" }) {
  return `<!doctype html><button id="b" data-telemetry-action="pull_requests.review.open">Submit review</button><div id="menu"></div><script>
    window.submits = 0;
    window.toggles = 0;
    setTimeout(() => {
      b.onclick = () => {
        window.toggles += 1;
        const open = b.dataset.telemetryAction.endsWith("open");
        b.dataset.telemetryAction = "pull_requests.review." + (open ? "cancel" : "open");
        setTimeout(() => {
          menu.innerHTML = open
            ? ["comment", "approve", "request changes"].map((v) => '<input type="radio" name="reviewEvent" value="' + v + '"' + (v === "${draft}" ? " checked" : "") + (${author} && v !== "comment" ? " disabled" : "") + ">").join("") + '<button onclick="submits += 1">Submit</button>'
            : "";
        }, 50);
      };
    }, ${delay});
  </script>`;
}

async function testGitHub() {
  const { context, close } = await launch(respond);
  const pages = {
    "/acme/api/pull/1/files": { delay: 600 },
    "/acme/api/pull/2/files": { author: true },
    "/acme/api/pull/3/files": { draft: "request changes" },
    "/acme/api/pull/4/files": {},
  };
  await context.route("https://github.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: pullRequestPage(pages[new URL(route.request().url()).pathname]) }),
  );
  const visit = async (number, fragment, choice) => {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(`https://github.com/acme/api/pull/${number}/files${fragment}`);
    if (choice) await page.waitForFunction((want) => document.querySelector("input:checked")?.value === want, choice);
    // Long enough for a wrong extra click to show.
    await page.waitForTimeout(1000);
    return page.evaluate(() => ({ choice: document.querySelector("input:checked")?.value, toggles, submits, hash: location.hash }));
  };
  const link = "#slack-inbox-review";
  const [late, own, draft, plainVisit] = await Promise.all([
    visit(1, link, "approve"),
    visit(2, link, "comment"),
    visit(3, link, "request changes"),
    visit(4, "", null),
  ]);
  assert.deepEqual(late, { choice: "approve", toggles: 1, submits: 0, hash: "" });
  assert.deepEqual(own, { choice: "comment", toggles: 1, submits: 0, hash: "" }, "your own pull request cannot be approved");
  assert.deepEqual(draft, { choice: "request changes", toggles: 1, submits: 0, hash: "" }, "an unfinished review keeps its choice");
  assert.deepEqual(plainVisit, { choice: undefined, toggles: 0, submits: 0, hash: "" }, "other visits are left alone");
  await close();
}

// The tests use separate browsers and run side by side.
Promise.all([testInbox(), testPane(), testCompose(), testTriage(), testGitHub()]).then(() => console.log("ok")).catch((error) => {
  console.error(error);
  process.exit(1);
});
