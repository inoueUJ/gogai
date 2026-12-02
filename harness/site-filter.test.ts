import { expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import {
  BLOCKED_REASON,
  KICKOFF_LABELS,
  MAX_PAGES_PER_CALL,
  OVER_LIMIT_REASON,
  isBlocked,
  isPrivateAddress,
  normalizeBlockList,
  runHomepageBuild,
  type BrowserBridge,
  type KVStore,
} from "@gogai/agent-core";
import { fixtureHistory } from "./node-bridge";

test("normalizes pasted hosts and URLs", () => {
  expect(normalizeBlockList([" HTTPS://WWW.Google.COM/path ", "", " # comment", "*.Example.COM", "google.com"])).toEqual(["google.com", "*.example.com"]);
});

test("matches hosts and subdomains without matching lookalikes", () => {
  for (const host of ["google.com", "mail.google.com", "https://WWW.GOOGLE.COM./path"]) {
    expect(isBlocked(host, ["google.com"])).toBe(true);
  }
  expect(isBlocked("deep.sub.example.com", ["*.example.com"])).toBe(true);
  expect(isBlocked("example.com", ["*.example.com"])).toBe(true);
  for (const url of ["https:/mail.google.com", "https:\\mail.google.com", "HTTPS://user:pw@Mail.Google.com:443/x"]) {
    expect(isBlocked(url, ["google.com"])).toBe(true);
  }
  expect(isBlocked("localhost:3000", ["localhost"])).toBe(true);
  expect(isBlocked("notgoogle.com", ["google.com"])).toBe(false);
  expect(isBlocked("google.com.evil.test", ["google.com"])).toBe(false);
});

interface RunToolsOptions {
  /** エージェントが getPageHtml で頼む URL。 */
  urls?: string[];
  blockedSites?: string[] | (() => Promise<string[]>);
  /** 記録から読み直して、続きから始める。 */
  resume?: boolean;
  /** 履歴の結果を届けた直後に呼ぶ。 */
  afterHistory?: () => void;
  /** にせのブラウザ。無ければ、どのページも「読めなかった」になる。 */
  scrape?: BrowserBridge["getPageHtml"];
  pinnedUrls?: string[];
  /** にせのフィードの読み手。無ければ、どの必ず読むページもフィードではない。 */
  feeds?: BrowserBridge["readFeeds"];
  /** 保存場所に、前の回の作業メモ（buildMemo）が残っている。再開を試すため。 */
  memo?: unknown;
  /** 記録（history）と、流れてくる出来事（live）を、好きな形にする。 */
  script?: { history: any[]; live: any[] };
  /** エージェントが作業場に書いた紙面のデータ。 */
  deliverable?: string;
  /** 保存場所に、前に作ったときの「必ず読むページの名前と読み方」が残っている。 */
  pinnedInfo?: unknown;
}

/** ネットワークもブラウザも使わずに、流れから届いた道具の依頼と、記録から読み直した依頼の両方を動かす。 */
async function runTools(opts: RunToolsOptions = {}) {
  const { urls = [], blockedSites, resume = false, afterHistory, scrape, pinnedUrls, feeds, memo, script, deliverable = '{"items":[]}', pinnedInfo } = opts;
  const results: any[] = [];
  const uploads: string[] = [];
  const calls: string[][] = [];
  const logs: string[] = [];
  const kickoffs: string[] = [];
  /** ファイルを送った（upload）と、最初の頼みごとを送った（kickoff）の順。 */
  const timeline: string[] = [];
  /** フィードとして読んでみた URL。呼ばれた回ごと。 */
  const feedReads: string[][] = [];
  const events = [
    { id: "history", type: "agent.custom_tool_use", name: "getHistory", input: { maxResults: 1 } },
    { id: "pages", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls } },
  ];
  const idle = { id: "idle", type: "session.status_idle", stop_reason: { type: "end_turn" } };
  async function* stream() { if (script) yield* script.live; else if (!resume) yield* events; yield idle; }
  const client = { beta: {
    agents: {
      // No cached agent is retrieved, so ensureAgent takes the create path. The update path is not under test here.
      retrieve: async () => { throw new Error("not found"); },
      create: async () => ({ id: "agent", version: 1 }),
      update: async () => ({ id: "agent", version: 2 }),
    },
    environments: { retrieve: async () => ({}) },
    sessions: {
      create: async () => ({ id: "session" }),
      retrieve: async () => ({ status: "idle" }), delete: async () => {},
      resources: { add: async (_id: string, body: any) => ({ mount_path: body.mount_path }) },
      events: {
        stream: async () => stream(),
        list: async function* () { if (script) yield* script.history; else if (resume) yield* events; },
        send: async (_id: string, body: any) => {
          for (const e of body.events) if (e.type === "user.message") { kickoffs.push(e.content[0].text); timeline.push("kickoff"); }
          const toolResults = body.events.filter((e: any) => e.type === "user.custom_tool_result");
          results.push(...toolResults);
          if (toolResults.some((e: any) => e.custom_tool_use_id === "history")) afterHistory?.();
        },
      },
    },
    files: {
      list: async function* () { yield { id: "output", filename: "homepage.json" }; },
      download: async () => new Response(deliverable),
      upload: async ({ file }: { file: File }) => { uploads.push(file.name); timeline.push(`upload ${file.name}`); return { id: `file-${uploads.length}` }; },
      delete: async () => {},
    },
  } } as unknown as Anthropic;
  /** 保存したもの。鍵ごとに、最後に書いた値。 */
  const saved: Record<string, unknown> = {};
  const store: KVStore = {
    get: async <T>(key: string) => (key === "uploadedFileIds" ? [] : key === "buildMemo" && memo ? memo : key === "pinnedInfo" && pinnedInfo ? pinnedInfo : "cached") as T,
    set: async (key, value) => { saved[key] = value; }, remove: async () => {},
  };
  const bridge: BrowserBridge = {
    getHistory: async () => ({ sites: fixtureHistory(), totalSitesSeen: fixtureHistory().length }),
    readFeeds: async (list) => {
      feedReads.push(list);
      return feeds ? feeds(list) : { pages: [], failed: [], rest: list };
    },
    getPageHtml: scrape ?? (async ({ urls }) => { calls.push(urls); return { pages: [], failed: urls.map(url => ({ url, reason: "unavailable" })) }; }),
  };
  const now = new Date("2026-11-23T00:00:00Z");
  const { page } = await runHomepageBuild({ client, store, bridge, blockedSites, pinnedUrls, now, resumeSessionId: resume ? "session" : undefined, callbacks: { onLog: line => logs.push(line) } });
  return { results, calls, logs, uploads, kickoffs, page, timeline, feedReads, saved };
}

test("filters history before capping and excludes blocked sites from the count", async () => {
  const { results } = await runTools({ blockedSites: ["news.ycombinator.com"] });
  const digest = JSON.parse(results[0].content[0].text);
  expect(digest.totalSitesSeen).toBe(fixtureHistory().length - 1);
  expect(digest.sites).toHaveLength(1);
  expect(JSON.stringify(digest)).not.toContain("news.ycombinator.com");
});

test("uses newly saved blocked sites for the next tool call in an active build", async () => {
  let savedSites: string[] = [];
  const { results, calls } = await runTools({
    urls: ["https://news.ycombinator.com"],
    blockedSites: async () => savedSites,
    afterHistory: () => { savedSites = ["news.ycombinator.com"]; },
  });
  expect(JSON.stringify(JSON.parse(results[0].content[0].text))).toContain("news.ycombinator.com");
  expect(calls).toEqual([]);
  expect(JSON.parse(results[1].content[0].text)).toEqual({
    pages: [],
    failed: [{ url: "https://news.ycombinator.com", reason: BLOCKED_REASON }],
  });
});

test("never forwards blocked or non-http URLs, including on resume", async () => {
  const urls = ["https://bank.test", "https://sub.bank.test", "https:/bank.test", "https:\\bank.test", "file:///secret", "chrome://settings", "javascript:alert(1)", "not a url"];
  for (const resume of [false, true]) {
    const { results, calls, logs } = await runTools({ urls, blockedSites: ["bank.test"], resume });
    expect(calls).toEqual([]);
    expect(results[1].is_error).toBeUndefined();
    expect(JSON.parse(results[1].content[0].text)).toEqual({ pages: [], failed: urls.map(url => ({ url, reason: BLOCKED_REASON })) });
    expect(logs).toContain("blocked: 8 url(s)");
  }
});

test("only forwards allowed URLs in mixed batches", async () => {
  const { results, calls } = await runTools({ urls: ["https://bank.test", "https://public.test"], blockedSites: ["bank.test"] });
  expect(calls).toEqual([["https://public.test"]]);
  expect(JSON.parse(results[1].content[0].text).failed).toEqual([
    { url: "https://bank.test", reason: BLOCKED_REASON },
    { url: "https://public.test", reason: "unavailable" },
  ]);
});

test("uses defaults when unset and honors an explicitly empty list", async () => {
  expect((await runTools({ urls: ["https://mail.google.com"] })).calls).toEqual([]);
  expect((await runTools({ urls: ["https://mail.google.com"], blockedSites: [] })).calls).toEqual([["https://mail.google.com"]]);
});

test("always blocks loopback, private and local-network hosts", () => {
  for (const url of [
    "http://localhost:5173", "http://127.0.0.2/", "http://0.0.0.0:8080", "http://2130706433/",
    "http://[::1]:3000/", "http://[::ffff:127.0.0.1]/", "http://[fd12::1]/", "http://[fe80::1]/",
    "http://10.0.0.5/", "http://172.20.1.1/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data",
    "http://100.100.1.1/", "http://router/", "http://printer.local/", "https://wiki.corp.internal/",
    "http://nas.lan/", "http://box.home.arpa/",
  ]) {
    expect(isBlocked(url, [])).toBe(true);
  }
  for (const url of ["https://8.8.8.8/", "https://172.32.0.1/", "https://192.169.0.1/", "https://news.ycombinator.com/", "https://[2606:4700::1111]/"]) {
    expect(isBlocked(url, [])).toBe(false);
  }
});

test("drops pages that redirected to a blocked host before uploading them", async () => {
  const redirector = "https://www.google.com/url?q=https://mail.google.com/";
  const { results, uploads } = await runTools({
    urls: [redirector, "https://public.test/"],
    blockedSites: ["mail.google.com"],
    scrape: async ({ urls }) => ({
      pages: [
        { url: urls[0]!, finalUrl: "https://mail.google.com/mail/u/0/", title: "Inbox", html: "<p>secret</p>" },
        { url: urls[1]!, finalUrl: "https://public.test/", title: "Public", html: "<p>news</p>" },
      ],
      failed: [],
    }),
  });
  const out = JSON.parse(results[1].content[0].text);
  expect(uploads).toHaveLength(1);
  expect(out.pages.map((p: any) => p.url)).toEqual(["https://public.test/"]);
  expect(out.failed).toEqual([{ url: redirector, reason: BLOCKED_REASON }]);
  expect(JSON.stringify(out)).not.toContain("Inbox");
});

test("classifies the addresses webRequest reports", () => {
  for (const ip of ["127.0.0.1", "192.168.179.1", "10.0.0.5", "::1", "::ffff:127.0.0.1", "fe80::1", "fd12::1"]) {
    expect(isPrivateAddress(ip)).toBe(true);
  }
  for (const ip of ["160.79.104.10", "8.8.8.8", "2606:4700::1111", "not an address"]) {
    expect(isPrivateAddress(ip)).toBe(false);
  }
});

test("drops pages served from a private address under a public-looking name", async () => {
  const urls = ["http://fritz.box/", "https://public.test/", "https://unknown.test/"];
  const { results, uploads } = await runTools({
    urls,
    blockedSites: [],
    scrape: async ({ urls }) => ({
      pages: [
        { url: urls[0]!, finalUrl: urls[0], ip: "192.168.179.1", title: "FRITZ!Box", html: "<p>router</p>" },
        { url: urls[1]!, finalUrl: urls[1], ip: "160.79.104.10", title: "Public", html: "<p>news</p>" },
        { url: urls[2]!, finalUrl: urls[2], title: "No address", html: "<p>kept</p>" },
      ],
      failed: [],
    }),
  });
  const out = JSON.parse(results[1].content[0].text);
  expect(uploads).toHaveLength(2);
  expect(out.pages.map((p: any) => p.url)).toEqual(["https://public.test/", "https://unknown.test/"]);
  expect(out.failed).toEqual([{ url: "http://fritz.box/", reason: BLOCKED_REASON }]);
  expect(JSON.stringify(out)).not.toContain("FRITZ");
});

test("the page is built from what the pages held; a URL the agent made up is dropped and logged", async () => {
  const scrape: BrowserBridge["getPageHtml"] = async ({ urls }) => ({
    pages: urls.map((url) => ({
      url,
      title: "Public",
      html: '<a href="https://public.test/a">A</a>',
      items: [{ url: "https://public.test/a", date: "2026-11-22T20:00:00.000Z" }],
    })),
    failed: [],
  });
  const deliverable = JSON.stringify({
    names: { "public.test": "パブリック" },
    items: [
      { url: "https://evil.test/?q=secret", headline: "作った URL" },
      { url: "https://public.test/a", headline: "本当にあった記事" },
    ],
  });
  const { page, logs } = await runTools({ urls: ["https://public.test/"], blockedSites: [], scrape, deliverable });
  expect(page.sections.map((s) => [s.name, s.items.map((e) => e.headline)])).toEqual([["パブリック", ["本当にあった記事"]]]);
  expect(logs).toContain("page: 1 sections, 1 items, top 1, quiz 0, dropped 1");
  expect(logs.some((l) => l.startsWith("dropped: ") && l.includes("https://evil.test/?q=secret"))).toBe(true);
});

// ---- 必ず読むページ ---------------------------------------------------------

const LIST = "https://x.test/i/lists/123";

/** どのページも取れる、にせのブラウザ。開いた URL を opened に残す。 */
const loadsAll = (opened: string[][]): BrowserBridge["getPageHtml"] => async ({ urls }) => {
  opened.push(urls);
  return { pages: urls.map((url) => ({ url, title: url, html: "<p>ok</p>" })), failed: [] };
};

test("a pinned page is opened even when the agent did not ask for it", async () => {
  const opened: string[][] = [];
  const { results, logs, kickoffs } = await runTools({ urls: ["https://public.test"], blockedSites: [], scrape: loadsAll(opened), pinnedUrls: [LIST] });
  expect(kickoffs[0]).toContain(`- ${LIST}`);
  expect(opened).toEqual([[LIST, "https://public.test"]]);
  expect(logs).toContain("pinned: 1 page(s)");
  expect(logs).toContain("pinned: added 1 page(s) the agent did not ask for");
  // 足したページも、結果に入れて伝える。エージェントは、頼んでいないページがあることを結果で知る。
  expect(JSON.parse(results[1].content[0].text).pages.map((p: any) => p.url)).toEqual([LIST, "https://public.test"]);
});

test("the browser side is told which URLs are pinned, in the spelling the agent used", async () => {
  const told: (string[] | undefined)[] = [];
  const scrape: BrowserBridge["getPageHtml"] = async ({ urls, pinned }) => {
    told.push(pinned);
    return { pages: urls.map((url) => ({ url, title: url, html: "<p>ok</p>" })), failed: [] };
  };
  // エージェントは、必ず読むページを末尾の / 付きで頼んだ。
  await runTools({ urls: [`${LIST}/`, "https://public.test"], blockedSites: [], scrape, pinnedUrls: [LIST] });
  expect(told).toEqual([[`${LIST}/`]]);
});

// ---- 必ず読むフィード（AI が始める前に、号外が読んで置く） ----------------------

const FEED = "https://feed.test/feed.xml";
/** FEED だけがフィードとして読める、にせの読み手。 */
const feedsOnly: BrowserBridge["readFeeds"] = async (urls) => ({
  pages: urls
    .filter((url) => url === FEED)
    .map((url) => ({ url, finalUrl: url, title: "フィードの名前", html: "<h1>f</h1><article>1</article><article>2</article><article>3</article>", kind: "feed" as const, items: [] })),
  failed: [],
  rest: urls.filter((url) => url !== FEED),
});

test("a pinned feed is read and placed before the agent starts, listed in the kickoff, and never opened as a page", async () => {
  const opened: string[][] = [];
  const { kickoffs, logs, timeline } = await runTools({
    urls: ["https://public.test"],
    blockedSites: [],
    scrape: loadsAll(opened),
    pinnedUrls: [FEED, LIST],
    feeds: feedsOnly,
  });
  // 最初の頼みごとより先に、フィードを作業場に置く。
  expect(timeline[0]).toStartWith("upload ");
  expect(timeline[1]).toBe("kickoff");
  // 頼みごとには、置いた場所を書く。開くページ（数に入る方）には、フィードでなかったものだけ。
  const [kickoff] = kickoffs;
  expect(kickoff).toContain(KICKOFF_LABELS.feeds);
  expect(kickoff).toContain(`- /mnt/session/uploads/feeds/`);
  expect(kickoff).toContain("フィードの名前");
  expect(kickoff).toContain(`- ${LIST}`);
  expect(kickoff).not.toContain(`- ${FEED}`);
  // ブラウザで開くのは、フィードでなかった必ず読むページと、エージェントが頼んだページだけ。
  expect(opened).toEqual([[LIST, "https://public.test"]]);
  expect(logs.some((line) => line.startsWith(`mounted ${FEED} -> /mnt/session/uploads/feeds/`) && line.endsWith(", feed, 3 items)"))).toBe(true);
  expect(logs).toContain("feeds: 1 placed before the agent starts, 1 pinned page(s) left for the browser");
});

test("when the build ends, it remembers the name and the kind of each pinned page, for the settings", async () => {
  const gone = "https://gone.test/feed";
  const { saved } = await runTools({
    urls: ["https://public.test"],
    blockedSites: [],
    scrape: loadsAll([]),
    pinnedUrls: [FEED, LIST],
    feeds: feedsOnly,
    deliverable: JSON.stringify({ names: { "x.test": "リストの名前" }, items: [] }),
    // 前に覚えたもの。もう貼っていないページの分は、忘れる。
    pinnedInfo: { [gone]: { name: "消したページ", kind: "feed" } },
  });
  expect(saved.pinnedInfo).toEqual({
    // AI が名前を付けなかったサイトは、フィードの題名。
    [FEED]: { name: "フィードの名前", kind: "feed" },
    [LIST]: { name: "リストの名前", kind: "page" },
  });
});

test(`feeds do not take the ${MAX_PAGES_PER_CALL} pages the agent opens`, async () => {
  const asked = Array.from({ length: MAX_PAGES_PER_CALL }, (_, i) => `https://site-${i}.test/`);
  const opened: string[][] = [];
  await runTools({ urls: asked, blockedSites: [], scrape: loadsAll(opened), pinnedUrls: [FEED], feeds: feedsOnly });
  expect(opened).toEqual([asked]);
});

test("a feed that redirected to a blocked site is not placed", async () => {
  const { kickoffs, uploads, logs } = await runTools({
    blockedSites: ["mail.google.com"],
    pinnedUrls: [FEED],
    feeds: async () => ({
      pages: [{ url: FEED, finalUrl: "https://mail.google.com/feed", title: "Inbox", html: "<p>secret</p>", kind: "feed" as const }],
      failed: [],
      rest: [],
    }),
  });
  expect(uploads).toEqual([]);
  expect(kickoffs[0]).not.toContain(KICKOFF_LABELS.feeds);
  expect(logs).toContain(`feed not read: ${FEED} (${BLOCKED_REASON})`);
});

test("on resume after the kickoff, feeds are not read again", async () => {
  const history = [{ id: "kickoff", type: "user.message", content: [{ type: "text", text: "今日の紙面を作って。" }] }];
  const { feedReads, kickoffs } = await runTools({ blockedSites: [], resume: true, pinnedUrls: [FEED], feeds: feedsOnly, script: { history, live: [] } });
  expect(feedReads).toEqual([]);
  expect(kickoffs).toEqual([]);
});

test("on resume before the kickoff, the feeds already placed are used again, not read and placed twice", async () => {
  const placed = { url: FEED, title: "フィードの名前", mountPath: "/mnt/session/uploads/feeds/f_0.html", bytes: 10, kind: "feed" };
  const memo = { sessionId: "session", history: [], sources: [], pinnedFeeds: { placed: [placed], pages: [LIST] } };
  const { feedReads, uploads, kickoffs } = await runTools({ blockedSites: [], resume: true, pinnedUrls: [FEED, LIST], feeds: feedsOnly, memo, script: { history: [], live: [] } });
  expect(feedReads).toEqual([]);
  expect(uploads).toEqual([]);
  expect(kickoffs[0]).toContain("- /mnt/session/uploads/feeds/f_0.html");
  expect(kickoffs[0]).toContain(`- ${LIST}`);
});

test("on resume, a pinned page is added to a page request that was never answered", async () => {
  const opened: string[][] = [];
  const { logs } = await runTools({ urls: ["https://public.test"], blockedSites: [], resume: true, scrape: loadsAll(opened), pinnedUrls: [LIST] });
  expect(opened).toEqual([[LIST, "https://public.test"]]);
  expect(logs).toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("on resume, a pinned page is not added again once a page request was already answered", async () => {
  // 落ちる前に、1回目の getPageHtml には返事が届いている。再開したあと、エージェントが2回目を頼む。
  const history = [
    { id: "kickoff", type: "user.message", content: [{ type: "text", text: "今日の紙面を作って。" }] },
    { id: "pages", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls: ["https://first.test"] } },
    { id: "pages-result", type: "user.custom_tool_result", custom_tool_use_id: "pages", content: [] },
  ];
  const live = [{ id: "pages-2", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls: ["https://second.test"] } }];
  const opened: string[][] = [];
  const { logs, kickoffs } = await runTools({ blockedSites: [], resume: true, scrape: loadsAll(opened), pinnedUrls: [LIST], script: { history, live } });
  expect(kickoffs).toEqual([]); // もう頼んであるので、頼み直さない
  expect(opened).toEqual([["https://second.test"]]);
  expect(logs).not.toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("a pinned page the agent did ask for is opened once, where the agent put it", async () => {
  const { calls, logs } = await runTools({ urls: ["https://public.test", `${LIST}/`], blockedSites: [], pinnedUrls: [LIST] });
  expect(calls).toEqual([["https://public.test", `${LIST}/`]]);
  expect(logs).not.toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("the blocked list wins over a pinned page, in the kickoff and at the tool", async () => {
  const { calls, kickoffs, logs } = await runTools({ urls: ["https://public.test"], blockedSites: ["x.test"], pinnedUrls: [LIST] });
  expect(kickoffs[0]).not.toContain(KICKOFF_LABELS.pinned);
  expect(calls).toEqual([["https://public.test"]]);
  expect(logs).not.toContain("pinned: 1 page(s)");
});

test("a site blocked after the build began is not opened, pinned or not", async () => {
  let savedSites: string[] = [];
  const { calls, results } = await runTools({
    urls: ["https://public.test"],
    blockedSites: async () => savedSites,
    afterHistory: () => { savedSites = ["x.test"]; },
    pinnedUrls: [LIST],
  });
  expect(calls).toEqual([["https://public.test"]]);
  expect(JSON.parse(results[1].content[0].text).failed[0]).toEqual({ url: LIST, reason: BLOCKED_REASON });
});

test(`one call opens at most ${MAX_PAGES_PER_CALL} pages; pinned pages take their places first`, async () => {
  const asked = Array.from({ length: MAX_PAGES_PER_CALL }, (_, i) => `https://site-${i}.test/`);
  const opened: string[][] = [];
  const { results } = await runTools({ urls: asked, blockedSites: [], scrape: loadsAll(opened), pinnedUrls: [LIST] });
  expect(opened).toEqual([[LIST, ...asked.slice(0, MAX_PAGES_PER_CALL - 1)]]);
  expect(JSON.parse(results[1].content[0].text).failed).toContainEqual({ url: asked.at(-1), reason: OVER_LIMIT_REASON });
});
