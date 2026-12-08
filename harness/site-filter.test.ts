import { expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import {
  BLOCKED_REASON,
  KICKOFF_LABELS,
  MAX_PAGES_PER_CALL,
  OVER_LIMIT_REASON,
  isBlocked,
  isPrivateAddress,
  localDay,
  normalizeBlockList,
  runHomepageBuild,
  type BrowserBridge,
  type KVStore,
  type PinnedGroup,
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

/** 作る時刻。 */
const NOW = new Date("2026-11-23T00:00:00Z");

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
  /** 保存場所に、AI が前に書いた見出しが残っている。 */
  headlines?: unknown;
  pinnedGroups?: PinnedGroup[];
  /** ファイルを送るところ（upload）が、いつも失敗する。 */
  uploadFails?: boolean;
}

/** ネットワークもブラウザも使わずに、流れから届いた道具の依頼と、記録から読み直した依頼の両方を動かす。 */
async function runTools(opts: RunToolsOptions = {}) {
  const { urls = [], blockedSites, resume = false, afterHistory, scrape, pinnedUrls, feeds, memo, script, deliverable = '{"items":[]}', pinnedInfo, headlines, pinnedGroups, uploadFails = false } = opts;
  const results: any[] = [];
  const uploads: string[] = [];
  /** 送ったファイルの中身。uploads と同じ順。 */
  const handed: string[] = [];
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
      upload: async ({ file }: { file: File }) => {
        if (uploadFails) throw new Error("upload failed");
        uploads.push(file.name); handed.push(await file.text()); timeline.push(`upload ${file.name}`); return { id: `file-${uploads.length}` };
      },
      delete: async () => {},
    },
  } } as unknown as Anthropic;
  /** 保存したもの。鍵ごとに、最後に書いた値。 */
  const saved: Record<string, unknown> = {};
  const store: KVStore = {
    get: async <T>(key: string) =>
      (key === "uploadedFileIds" ? []
        : key === "buildMemo" && memo ? memo
        : key === "pinnedInfo" && pinnedInfo ? pinnedInfo
        : key === "headlines" && headlines ? headlines
        : "cached") as T,
    set: async (key, value) => { saved[key] = value; }, remove: async () => {},
  };
  const bridge: BrowserBridge = {
    getHistory: async () => ({ sites: fixtureHistory(), totalSitesSeen: fixtureHistory().length }),
    readFeeds: async (list) => {
      feedReads.push(list);
      return feeds ? feeds(list) : { feeds: [], failed: [], rest: list };
    },
    getPageHtml: scrape ?? (async ({ urls }) => { calls.push(urls); return { pages: [], failed: urls.map(url => ({ url, reason: "unavailable" })) }; }),
  };
  const { page, feeds: feedCounts } = await runHomepageBuild({ client, store, bridge, blockedSites, pinnedUrls, pinnedGroups, now: NOW, resumeSessionId: resume ? "session" : undefined, callbacks: { onLog: line => logs.push(line) } });
  return { results, calls, logs, uploads, handed, kickoffs, page, timeline, feedReads, saved, feedCounts };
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
/** フィードの記事3件。どれも、作る時刻の数時間前に出た。 */
const ARTICLES = [1, 2, 3].map((n) => ({
  title: `Original title ${n}`,
  link: `https://feed.test/${n}`,
  date: new Date(NOW.getTime() - n * 3_600_000).toISOString(),
  summary: `summary ${n}`,
}));
/** FEED だけがフィードとして読める、にせの読み手。返すのは、読んだフィードそのもの。絞るのは号外。 */
const feedsOnly: BrowserBridge["readFeeds"] = async (urls) => ({
  feeds: urls.filter((url) => url === FEED).map((url) => ({ url, finalUrl: url, feed: { title: "フィードの名前", items: ARTICLES } })),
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
  expect(kickoff).toContain("フィードの名前、記事3件、");
  expect(kickoff).toContain("フィードの記事は、全部で3件。");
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
    // 覚えるのは、紙面を作れた回だけ。だから、AI はフィードの記事を1件書いている。
    deliverable: JSON.stringify({ names: { "x.test": "リストの名前" }, items: [{ url: "https://feed.test/1", headline: "フィードの記事" }] }),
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

test("a feed that redirected to a blocked site is not placed, and its articles never reach the page", async () => {
  const { kickoffs, uploads, logs, page } = await runTools({
    blockedSites: ["mail.google.com"],
    pinnedUrls: [FEED],
    feeds: async () => ({
      feeds: [{ url: FEED, finalUrl: "https://mail.google.com/feed", feed: { title: "Inbox", items: [{ title: "secret", link: "https://mail.google.com/1" }] } }],
      failed: [],
      rest: [],
    }),
  });
  expect(uploads).toEqual([]);
  expect(kickoffs[0]).not.toContain(KICKOFF_LABELS.feeds);
  expect(logs).toContain(`feed not read: ${FEED} (${BLOCKED_REASON})`);
  // 元の題で紙面に出る道がある。だから、送らないフィードの記事は、紙面の候補にもしない。
  expect(page.sections).toEqual([]);
});

test("a feed served from a private address is not placed either", async () => {
  const { uploads, logs, page } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: async () => ({ feeds: [{ url: FEED, finalUrl: FEED, ip: "192.168.1.10", feed: { title: "NAS", items: ARTICLES } }], failed: [], rest: [] }),
  });
  expect(uploads).toEqual([]);
  expect(logs).toContain(`feed not read: ${FEED} (${BLOCKED_REASON})`);
  expect(page.sections).toEqual([]);
});

// ---- フィードの記事は、AI が選ばない。号外が窓を切り、見出しを覚える ----------------

test("every article of a feed's window reaches the page; one the agent missed shows its original title and is not remembered", async () => {
  const deliverable = JSON.stringify({
    names: { "feed.test": "フィード" },
    items: [
      { url: "https://feed.test/2", headline: "2番目の記事", quiz: { question: "問い", answer: "答え" } },
      { url: "https://feed.test/1", headline: "1番目の記事" },
    ],
  });
  const { page, logs, saved, feedCounts } = await runTools({ blockedSites: [], pinnedUrls: [FEED], feeds: feedsOnly, deliverable });
  // AI が書いた2件は、AI の順。書き漏らした1件は、その下に、元の題で。
  expect(page.sections.map((s) => [s.name, s.items.map((e) => e.headline)])).toEqual([["フィード", ["2番目の記事", "1番目の記事", "Original title 3"]]]);
  expect(page.quiz.map((q) => q.question)).toEqual(["問い"]);
  expect(logs).toContain("feed articles: window 3 in 1 feed(s), given 3, remembered 0, waiting 0");
  expect(logs).toContain("feed headlines: given 3, written 2, missed 1");
  expect(logs).toContain("page: 1 sections, 3 items, top 2, quiz 1, untitled 1");
  expect(feedCounts).toEqual({ given: 3, written: 2, untitled: 1 });
  // 覚えるのは、AI が書いた見出しだけ。書き漏らした記事は、次の回にもう一度渡る。
  const today = localDay(NOW);
  expect(saved.headlines).toEqual({
    [FEED]: {
      readDay: today,
      items: {
        "https://feed.test/1": { headline: "1番目の記事", day: today, date: ARTICLES[0]!.date },
        "https://feed.test/2": { headline: "2番目の記事", day: today, date: ARTICLES[1]!.date },
      },
    },
  });
});

test("when the agent writes nothing for the feed articles it was handed, the build has no page, and nothing is remembered", async () => {
  // AI が、空の一覧を書いた。号外は、元の題だけの紙面を作らない。呼んだ側（拡張機能）が、失敗にして、前の紙面を残す。
  const { page, logs, saved, feedCounts } = await runTools({ blockedSites: [], pinnedUrls: [FEED], feeds: feedsOnly, deliverable: '{"items":[]}' });
  expect(page.sections).toEqual([]);
  expect(feedCounts).toEqual({ given: 3, written: 0, untitled: 0 });
  expect(logs).toContain("feed headlines: given 3, written 0, missed 3");
  expect(logs).toContain("page: 0 sections, 0 items, top 0, quiz 0, dropped 1");
  expect(logs.some((line) => line.startsWith("dropped: AI が、渡したフィードの記事（3件）"))).toBe(true);
  // 失敗した回のことは、何も覚えない。載せた記事も、見出しも、札の名前も、書き換えない。次の回に、同じ3件をもう一度渡す。
  expect([saved.shownHistory, saved.headlines, saved.pinnedInfo]).toEqual([undefined, undefined, undefined]);
});

test("the agent wrote a page's article but none of the feed articles it was handed: still no page, and what was remembered stays as it was", async () => {
  const scrape: BrowserBridge["getPageHtml"] = async ({ urls }) => ({
    pages: urls.map((url) => ({
      url,
      title: "Public",
      html: '<a href="https://public.test/a">A</a>',
      items: [{ url: "https://public.test/a", date: "2026-11-22T20:00:00.000Z" }],
    })),
    failed: [],
  });
  const { page, logs, saved, feedCounts } = await runTools({
    urls: ["https://public.test/"],
    blockedSites: [],
    scrape,
    pinnedUrls: [FEED],
    feeds: feedsOnly,
    // 前の日までに覚えたこと。記事1の見出しと、札の名前。
    headlines: headlinedOn("2026-11-01", 1),
    pinnedInfo: { [FEED]: { name: "前に付いた名前", kind: "feed" } },
    // AI は、開いたページの記事だけを書いた。渡したフィードの記事（2と3）は、1件も書いていない。
    deliverable: JSON.stringify({
      names: { "public.test": "パブリック", "feed.test": "今日の名前" },
      items: [{ url: "https://public.test/a", headline: "開いたページの記事" }],
    }),
  });
  expect(page.sections).toEqual([]);
  expect(feedCounts).toEqual({ given: 2, written: 0, untitled: 0 });
  expect(logs).toContain("feed headlines: given 2, written 0, missed 2");
  expect(logs).toContain("page: 0 sections, 0 items, top 0, quiz 0, dropped 1");
  expect(logs).toContain("dropped: AI が、渡したフィードの記事（2件）に、見出しを1件も書かなかった。この回は、紙面を作らない");
  // 載せた記事も、見出しも、札の名前も、保存し直していない。前に覚えたままになる。
  expect([saved.shownHistory, saved.headlines, saved.pinnedInfo]).toEqual([undefined, undefined, undefined]);
});

/** 前の日までに、AI が ARTICLES の先頭 count 件に書いた見出し。 */
const headlinedOn = (day: string, count = ARTICLES.length) => ({
  [FEED]: {
    readDay: day,
    items: Object.fromEntries(ARTICLES.slice(0, count).map((a, i) => [a.link, { headline: `覚えていた見出し${i + 1}`, day, date: a.date }])),
  },
});

test("articles headlined on an earlier day are not handed to the agent again; only the new one is", async () => {
  const { uploads, kickoffs, logs, page } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: feedsOnly,
    headlines: headlinedOn("2026-11-01", 2),
    deliverable: JSON.stringify({ items: [{ url: "https://feed.test/3", headline: "今日の見出し" }] }),
  });
  expect(uploads).toHaveLength(1);
  expect(kickoffs[0]).toContain("記事1件、");
  expect(logs).toContain("feed articles: window 3 in 1 feed(s), given 1, remembered 2, waiting 0");
  expect(logs).toContain("feed headlines: given 1, written 1, missed 0");
  // 今日 AI が順位を付けた記事が先。残りは、覚えていた見出しで、新しい順。
  expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["今日の見出し", "覚えていた見出し1", "覚えていた見出し2"]);
  expect(page.top.map((e) => e.headline)).toEqual(["今日の見出し"]);
});

test("a feed with nothing new is not placed at all, and still fills its section from what 号外 remembers", async () => {
  const { uploads, kickoffs, logs, page, saved } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: feedsOnly,
    headlines: headlinedOn("2026-11-01"),
    // 前に作ったときに、AI が付けた名前。今日は、AI がこのフィードを読まないので、名前を書かない。
    pinnedInfo: { [FEED]: { name: "前に付いた名前", kind: "feed" } },
  });
  expect(uploads).toEqual([]);
  expect(kickoffs[0]).not.toContain(KICKOFF_LABELS.feeds);
  expect(logs).toContain("feed articles: window 3 in 1 feed(s), given 0, remembered 3, waiting 0");
  expect(logs).toContain("feeds: 0 placed before the agent starts, 0 pinned page(s) left for the browser");
  expect(logs.some((line) => line.startsWith("feed headlines:"))).toBe(false);
  expect(page.sections.map((s) => [s.name, s.items.map((e) => e.headline)])).toEqual([
    ["前に付いた名前", ["覚えていた見出し1", "覚えていた見出し2", "覚えていた見出し3"]],
  ]);
  // 今日 AI が読んでいないので、今日の3本もクイズも、このフィードからは出ない。
  expect([page.top, page.quiz]).toEqual([[], []]);
  // 名前も、見出しも、覚えたまま。読んだ日だけが新しくなる。
  expect(saved.pinnedInfo).toEqual({ [FEED]: { name: "前に付いた名前", kind: "feed" } });
  expect(saved.headlines).toEqual({ [FEED]: { ...headlinedOn("2026-11-01")[FEED], readDay: localDay(NOW) } });
});

test("rebuilding on the same day hands today's articles over again, so the top and the quiz do not go empty", async () => {
  const { uploads, logs, page } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: feedsOnly,
    headlines: headlinedOn(localDay(NOW)),
    deliverable: JSON.stringify({
      items: ARTICLES.map((a, i) => ({ url: a.link, headline: `書き直した見出し${i + 1}`, ...(i === 0 ? { quiz: { question: "問い", answer: "答え" } } : {}) })),
    }),
  });
  expect(uploads).toHaveLength(1);
  expect(logs).toContain("feed articles: window 3 in 1 feed(s), given 3, remembered 0, waiting 0");
  expect(page.top).toHaveLength(3);
  expect(page.quiz).toHaveLength(1);
});

test("on a same-day rebuild, articles that came out after the morning's build are handed to the agent first, and reach the page", async () => {
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
  // 朝、上限の8件に見出しを書いた。そのあと、2件が出た。
  const morning = Array.from({ length: 8 }, (_, i) => ({ title: `Morning ${i + 1}`, link: `https://feed.test/am-${i + 1}`, date: hoursAgo(i + 3) }));
  const later = [1, 2].map((n) => ({ title: `Later ${n}`, link: `https://feed.test/pm-${n}`, date: hoursAgo(n) }));
  const today = localDay(NOW);
  const { handed, kickoffs, logs, page } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: async () => ({ feeds: [{ url: FEED, finalUrl: FEED, feed: { title: "フィードの名前", items: [...later, ...morning] } }], failed: [], rest: [] }),
    headlines: { [FEED]: { readDay: today, items: Object.fromEntries(morning.map((a, i) => [a.link, { headline: `朝の見出し${i + 1}`, day: today, date: a.date }])) } },
    // AI は、渡された8件に、順位を付け直した。あとから出た記事が、1位と3位。
    deliverable: JSON.stringify({
      items: [
        { url: later[1]!.link, headline: "あとから出た記事2" },
        { url: morning[0]!.link, headline: "朝の記事1" },
        { url: later[0]!.link, headline: "あとから出た記事1" },
        ...morning.slice(1, 6).map((a, i) => ({ url: a.link, headline: `朝の記事${i + 2}` })),
      ],
    }),
  });
  // 渡したのは8件。あとから出た2件が先で、残りの6つに、朝の記事を新しい順。朝の古い2件は、渡し直さない（見出しは覚えている）。
  expect(logs).toContain("feed articles: window 10 in 1 feed(s), given 8, remembered 2, waiting 0");
  expect(kickoffs[0]).toContain("フィードの記事は、全部で8件。");
  expect(handed).toHaveLength(1);
  expect(handed[0]!.match(/<article>/g)).toHaveLength(8);
  for (const article of [...later, ...morning.slice(0, 6)]) expect(handed[0]).toContain(`href="${article.link}"`);
  for (const article of morning.slice(6)) expect(handed[0]).not.toContain(`href="${article.link}"`);
  expect(logs).toContain("feed headlines: given 8, written 8, missed 0");
  // 紙面の席は、今回の順位の順。あとから出た記事が、朝の記事に押し出されない。
  expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["あとから出た記事2", "朝の記事1", "あとから出た記事1", "朝の記事2", "朝の記事3"]);
  expect(page.top.map((e) => e.headline)).toEqual(["あとから出た記事2", "朝の記事1", "あとから出た記事1"]);
});

test("a feed that could not be placed still shows what 号外 remembers, and its articles are not counted as missed", async () => {
  // ファイルを送れなかった（upload が失敗した）。窓の記事は、紙面の候補のまま。
  const { logs, page, feedCounts, kickoffs } = await runTools({
    blockedSites: [],
    pinnedUrls: [FEED],
    feeds: feedsOnly,
    headlines: headlinedOn("2026-11-01", 1),
    uploadFails: true,
  });
  expect(logs.some((line) => line.startsWith(`feed not read: ${FEED} (作業場に置けなかった`))).toBe(true);
  expect(kickoffs[0]).not.toContain(KICKOFF_LABELS.feeds);
  // 渡せなかった2件は、渡した数に入れない。次の回を待つ分に数える。
  expect(logs).toContain("feed articles: window 3 in 1 feed(s), given 0, remembered 1, waiting 2");
  expect(feedCounts.given).toBe(0);
  expect(page.sections[0]!.items.map((e) => e.headline)).toEqual(["覚えていた見出し1", "Original title 2", "Original title 3"]);
});

test("two feeds in one group share one section: the window is cut for the group, and the quiet feed keeps a seat", async () => {
  const BUSY = "https://busy.test/feed";
  const QUIET = "https://quiet.test/feed";
  const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
  const busy = Array.from({ length: 7 }, (_, i) => ({ title: `Busy ${i + 1}`, link: `https://busy.test/${i + 1}`, date: hoursAgo(i + 1) }));
  const quiet = [{ title: "Quiet 1", link: "https://quiet.test/1", date: hoursAgo(40) }];
  const { page, logs, kickoffs } = await runTools({
    blockedSites: [],
    pinnedUrls: [BUSY, QUIET],
    pinnedGroups: [{ name: "まとめ", urls: [BUSY, QUIET] }],
    feeds: async () => ({
      feeds: [
        { url: BUSY, finalUrl: BUSY, feed: { title: "Busy", items: busy } },
        { url: QUIET, finalUrl: QUIET, feed: { title: "Quiet", items: quiet } },
      ],
      failed: [],
      rest: [],
    }),
    // AI は、細かい知らせの多いフィードの記事を上に、静かなフィードの記事を一番下に並べた。
    deliverable: JSON.stringify({
      items: [...busy.map((a, i) => ({ url: a.link, headline: `細かい知らせ${i + 1}` })), { url: "https://quiet.test/1", headline: "静かなブログの記事" }],
    }),
  });
  // 窓は、枠で1つ。3日以内の8件の全部。8件とも AI に渡る（1つのセクションから8件まで）。
  expect(logs).toContain("feed articles: window 8 in 2 feed(s), given 8, remembered 0, waiting 0");
  expect(kickoffs[0]).toContain("フィードの記事は、全部で8件。");
  expect(page.sections.map((s) => [s.name, s.items.map((e) => e.headline)])).toEqual([
    ["まとめ", ["細かい知らせ1", "細かい知らせ2", "細かい知らせ3", "細かい知らせ4", "静かなブログの記事"]],
  ]);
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
