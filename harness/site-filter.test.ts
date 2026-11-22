import { expect, test } from "bun:test";
import type Anthropic from "@anthropic-ai/sdk";
import { isBlocked, isPrivateAddress, normalizeBlockList, runHomepageBuild, type BrowserBridge, type KVStore } from "@gogai/agent-core";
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

/** ネットワークもブラウザも使わずに、流れから届いた道具の依頼と、記録から読み直した依頼の両方を動かす。 */
async function runTools(urls: string[], blockedSites?: string[] | (() => Promise<string[]>), resume = false, afterHistory?: () => void, scrape?: BrowserBridge["getPageHtml"], pinnedUrls?: string[], script?: { history: any[]; live: any[] }) {
  const results: any[] = [];
  const uploads: string[] = [];
  const calls: string[][] = [];
  const logs: string[] = [];
  const kickoffs: string[] = [];
  const events = [
    { id: "history", type: "agent.custom_tool_use", name: "getHistory", input: { maxResults: 1 } },
    { id: "pages", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls } },
  ];
  const idle = { id: "idle", type: "session.status_idle", stop_reason: { type: "end_turn" } };
  // script を渡すと、記録（history）と、流れてくる出来事（live）を、好きな形にできる。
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
          for (const e of body.events) if (e.type === "user.message") kickoffs.push(e.content[0].text);
          const toolResults = body.events.filter((e: any) => e.type === "user.custom_tool_result");
          results.push(...toolResults);
          if (toolResults.some((e: any) => e.custom_tool_use_id === "history")) afterHistory?.();
        },
      },
    },
    files: {
      list: async function* () { yield { id: "output", filename: "homepage.tsx" }; },
      download: async () => new Response("export default function PersonalizedHomepage() {}"),
      upload: async ({ file }: { file: File }) => { uploads.push(file.name); return { id: `file-${uploads.length}` }; },
      delete: async () => {},
    },
  } } as unknown as Anthropic;
  const store: KVStore = {
    get: async <T>(key: string) => (key === "uploadedFileIds" ? [] : "cached") as T,
    set: async () => {}, remove: async () => {},
  };
  const bridge: BrowserBridge = {
    getHistory: async () => ({ sites: fixtureHistory(), totalSitesSeen: fixtureHistory().length }),
    getPageHtml: scrape ?? (async ({ urls }) => { calls.push(urls); return { pages: [], failed: urls.map(url => ({ url, reason: "unavailable" })) }; }),
  };
  await runHomepageBuild({ client, store, bridge, blockedSites, pinnedUrls, resumeSessionId: resume ? "session" : undefined, callbacks: { onLog: line => logs.push(line) } });
  return { results, calls, logs, uploads, kickoffs };
}

test("filters history before capping and excludes blocked sites from the count", async () => {
  const { results } = await runTools([], ["news.ycombinator.com"]);
  const digest = JSON.parse(results[0].content[0].text);
  expect(digest.totalSitesSeen).toBe(fixtureHistory().length - 1);
  expect(digest.sites).toHaveLength(1);
  expect(JSON.stringify(digest)).not.toContain("news.ycombinator.com");
});

test("uses newly saved blocked sites for the next tool call in an active build", async () => {
  let savedSites: string[] = [];
  const { results, calls } = await runTools(
    ["https://news.ycombinator.com"],
    async () => savedSites,
    false,
    () => { savedSites = ["news.ycombinator.com"]; },
  );
  expect(JSON.stringify(JSON.parse(results[0].content[0].text))).toContain("news.ycombinator.com");
  expect(calls).toEqual([]);
  expect(JSON.parse(results[1].content[0].text)).toEqual({
    pages: [],
    failed: [{ url: "https://news.ycombinator.com", reason: "blocked by the user's settings" }],
  });
});

test("never forwards blocked or non-http URLs, including on resume", async () => {
  const urls = ["https://bank.test", "https://sub.bank.test", "https:/bank.test", "https:\\bank.test", "file:///secret", "chrome://settings", "javascript:alert(1)", "not a url"];
  for (const resume of [false, true]) {
    const { results, calls, logs } = await runTools(urls, ["bank.test"], resume);
    expect(calls).toEqual([]);
    expect(results[1].is_error).toBeUndefined();
    expect(JSON.parse(results[1].content[0].text)).toEqual({ pages: [], failed: urls.map(url => ({ url, reason: "blocked by the user's settings" })) });
    expect(logs).toContain("blocked: 8 url(s)");
  }
});

test("only forwards allowed URLs in mixed batches", async () => {
  const { results, calls } = await runTools(["https://bank.test", "https://public.test"], ["bank.test"]);
  expect(calls).toEqual([["https://public.test"]]);
  expect(JSON.parse(results[1].content[0].text).failed).toEqual([
    { url: "https://bank.test", reason: "blocked by the user's settings" },
    { url: "https://public.test", reason: "unavailable" },
  ]);
});

test("uses defaults when unset and honors an explicitly empty list", async () => {
  expect((await runTools(["https://mail.google.com"])).calls).toEqual([]);
  expect((await runTools(["https://mail.google.com"], [])).calls).toEqual([["https://mail.google.com"]]);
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
  const { results, uploads } = await runTools([redirector, "https://public.test/"], ["mail.google.com"], false, undefined, async ({ urls }) => ({
    pages: [
      { url: urls[0]!, finalUrl: "https://mail.google.com/mail/u/0/", title: "Inbox", html: "<p>secret</p>" },
      { url: urls[1]!, finalUrl: "https://public.test/", title: "Public", html: "<p>news</p>" },
    ],
    failed: [],
  }));
  const out = JSON.parse(results[1].content[0].text);
  expect(uploads).toHaveLength(1);
  expect(out.pages.map((p: any) => p.url)).toEqual(["https://public.test/"]);
  expect(out.failed).toEqual([{ url: redirector, reason: "blocked by the user's settings" }]);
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
  const { results, uploads } = await runTools(urls, [], false, undefined, async ({ urls }) => ({
    pages: [
      { url: urls[0]!, finalUrl: urls[0], ip: "192.168.179.1", title: "FRITZ!Box", html: "<p>router</p>" },
      { url: urls[1]!, finalUrl: urls[1], ip: "160.79.104.10", title: "Public", html: "<p>news</p>" },
      { url: urls[2]!, finalUrl: urls[2], title: "No address", html: "<p>kept</p>" },
    ],
    failed: [],
  }));
  const out = JSON.parse(results[1].content[0].text);
  expect(uploads).toHaveLength(2);
  expect(out.pages.map((p: any) => p.url)).toEqual(["https://public.test/", "https://unknown.test/"]);
  expect(out.failed).toEqual([{ url: "http://fritz.box/", reason: "blocked by the user's settings" }]);
  expect(JSON.stringify(out)).not.toContain("FRITZ");
});

test("a finished page that breaks the page contract is reported in the log, not rejected", async () => {
  // にせの Anthropic は、中身の無い部品を返す。React も、リンクも、決まった枠も無い。
  const { logs } = await runTools([]);
  const line = logs.find((l) => l.startsWith("contract:")) ?? "";
  expect(line).toStartWith("contract: 3 broken");
  expect(line).toContain("決まった枠（g-page）で書いている");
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
  const { results, logs, kickoffs } = await runTools(["https://public.test"], [], false, undefined, loadsAll(opened), [LIST]);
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
  await runTools([`${LIST}/`, "https://public.test"], [], false, undefined, scrape, [LIST]);
  expect(told).toEqual([[`${LIST}/`]]);
});

test("a feed is marked in the result the agent reads, and its items are counted in the log", async () => {
  const feedHtml = "<h1>f</h1><article>1</article><article>2</article><article>3</article>";
  const scrape: BrowserBridge["getPageHtml"] = async ({ urls }) => ({
    pages: urls.map((url) => ({ url, title: url, html: url === LIST ? feedHtml : "<p>ok</p>", ...(url === LIST ? { kind: "feed" as const } : {}) })),
    failed: [],
  });
  const { results, logs } = await runTools(["https://public.test"], [], false, undefined, scrape, [LIST]);
  const pages = JSON.parse(results[1].content[0].text).pages;
  expect(pages.map((p: any) => [p.url, p.kind])).toEqual([
    [LIST, "feed"],
    ["https://public.test", undefined],
  ]);
  expect(logs.some((line) => line.startsWith(`mounted ${LIST} `) && line.endsWith(", feed, 3 items)"))).toBe(true);
});

test("on resume, a pinned page is added to a page request that was never answered", async () => {
  const opened: string[][] = [];
  const { logs } = await runTools(["https://public.test"], [], true, undefined, loadsAll(opened), [LIST]);
  expect(opened).toEqual([[LIST, "https://public.test"]]);
  expect(logs).toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("on resume, a pinned page is not added again once a page request was already answered", async () => {
  // 落ちる前に、1回目の getPageHtml には返事が届いている。再開したあと、エージェントが2回目を頼む。
  const history = [
    { id: "kickoff", type: "user.message", content: [{ type: "text", text: "Build today's homepage." }] },
    { id: "pages", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls: ["https://first.test"] } },
    { id: "pages-result", type: "user.custom_tool_result", custom_tool_use_id: "pages", content: [] },
  ];
  const live = [{ id: "pages-2", type: "agent.custom_tool_use", name: "getPageHtml", input: { urls: ["https://second.test"] } }];
  const opened: string[][] = [];
  const { logs, kickoffs } = await runTools([], [], true, undefined, loadsAll(opened), [LIST], { history, live });
  expect(kickoffs).toEqual([]); // もう頼んであるので、頼み直さない
  expect(opened).toEqual([["https://second.test"]]);
  expect(logs).not.toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("a pinned page the agent did ask for is opened once, where the agent put it", async () => {
  const { calls, logs } = await runTools(["https://public.test", `${LIST}/`], [], false, undefined, undefined, [LIST]);
  expect(calls).toEqual([["https://public.test", `${LIST}/`]]);
  expect(logs).not.toContain("pinned: added 1 page(s) the agent did not ask for");
});

test("the blocked list wins over a pinned page, in the kickoff and at the tool", async () => {
  const { calls, kickoffs, logs } = await runTools(["https://public.test"], ["x.test"], false, undefined, undefined, [LIST]);
  expect(kickoffs[0]).not.toContain("Pinned pages");
  expect(calls).toEqual([["https://public.test"]]);
  expect(logs).not.toContain("pinned: 1 page(s)");
});

test("a site blocked after the build began is not opened, pinned or not", async () => {
  let savedSites: string[] = [];
  const { calls, results } = await runTools(
    ["https://public.test"],
    async () => savedSites,
    false,
    () => { savedSites = ["x.test"]; },
    undefined,
    [LIST],
  );
  expect(calls).toEqual([["https://public.test"]]);
  expect(JSON.parse(results[1].content[0].text).failed[0]).toEqual({ url: LIST, reason: "blocked by the user's settings" });
});

test("one call opens at most 8 pages; pinned pages take their places first", async () => {
  const asked = Array.from({ length: 8 }, (_, i) => `https://site-${i}.test/`);
  const opened: string[][] = [];
  const { results } = await runTools(asked, [], false, undefined, loadsAll(opened), [LIST]);
  expect(opened).toEqual([[LIST, ...asked.slice(0, 7)]]);
  expect(JSON.parse(results[1].content[0].text).failed).toContainEqual({
    url: "https://site-7.test/",
    reason: "not loaded: one call opens at most 8 pages",
  });
});

test("the log says how many posts a feed page carried", async () => {
  const { logs } = await runTools([LIST], [], false, undefined, async ({ urls }) => ({
    pages: [{ url: urls[0]!, title: "List", html: "<div><article><p>a</p></article><article><p>b</p></article></div>" }],
    failed: [],
  }));
  expect(logs.some((line) => line.startsWith(`mounted ${LIST}`) && line.endsWith(", 2 posts)"))).toBe(true);
});
