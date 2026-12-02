import { canonicalUrl, type PinnedGroup } from './pinned';
import type { CatalogItem } from './types';

/**
 * 紙面の形を決める。docs/page-design.md の決まりを、ここでコードにする。
 *
 * 役目の分け方：AI が書くのは判断（どの記事か、衝撃度の順、見出し、クイズ）だけ。
 * URL が本当に読んだページにあるか、日時、絵、どのサイトのセクションか、何件まで、
 * どれが「今日の3本」か、は号外がここで決める。AI の言うことを、そのまま画面に出さない。
 *
 * chrome も node:* も読み込まないので、Chrome の外で試せる（harness/page-model.test.ts）。
 */

/** 1つのセクションに出す記事の数。貼れるものを増やしたので、1つのセクションは短くした（6から5）。 */
export const MAX_ITEMS_PER_SECTION = 5;
/** 一番上に出す数。 */
export const TOP_COUNT = 3;
/**
 * 記事が紙面に出られる日数。日時のある記事は出た時から、前に載せた記事は初めて載せた日から数える。
 * 24時間では、週末をはさんだ月曜に、会社のブログの記事（金曜に出た）が全部消えた（docs/page-design.md）。
 */
export const FRESH_DAYS = 3;
/** 前に載せた記事を、何日分覚えておくか。初めて載せた日を知るために、FRESH_DAYS より長く覚える。 */
export const SHOWN_DAYS_KEPT = 7;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** 時計のずれ。少し先の日時も、新しいとして受け取る。 */
const CLOCK_SKEW_MS = HOUR_MS;

// ---------------------------------------------------------------------------
// AI が書くもの
// ---------------------------------------------------------------------------

/** AI が /mnt/session/outputs/homepage.json に書くもの。指示文の「紙面の形」と同じ。 */
export interface AgentPage {
  /** サイト（www. を取ったホスト名）ごとの、短い名前。 */
  names: Record<string, string>;
  /** 全部のサイトをまとめて、衝撃度の高い順。 */
  items: AgentItem[];
}

export interface AgentItem {
  url: string;
  headline: string;
  /** 人の投稿のときだけ。投稿した人の名前。 */
  who?: string;
  /** そのサイトで一番衝撃度が高い記事にだけ。 */
  quiz?: { question: string; answer: string };
}

const MAX_HEADLINE = 80;
const MAX_WHO = 40;
const MAX_QUIZ = 200;
const MAX_NAME = 30;

/** 字を整える。空白をまとめ、長すぎれば切る。字でなければ空。 */
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const squashed = value.replace(/\s+/g, ' ').trim();
  const chars = [...squashed];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : squashed;
}

/**
 * AI が書いた字を、紙面のデータとして読む。
 * 形が少し崩れていても、読める記事は残す。崩れた記事は捨て、何を捨てたかを返す。
 * 読めない（JSON でない、items が無い）ときは null。
 */
export function parseAgentPage(raw: string): { page: AgentPage; problems: string[] } | null {
  // 返事の中に ```json で囲んで書くことがある。囲みがあれば、中だけを読む。
  const fenced = raw.match(/```(?:json)?\s*\n([\s\S]*?)```/)?.[1] ?? raw;
  let data: unknown;
  try {
    data = JSON.parse(fenced.trim());
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) return null;

  const problems: string[] = [];
  const items: AgentItem[] = [];
  for (const [i, entry] of ((data as { items: unknown[] }).items).entries()) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const url = typeof e.url === 'string' ? e.url.trim() : '';
    const headline = text(e.headline, MAX_HEADLINE);
    if (!url || !headline) {
      problems.push(`${i + 1}件目：url か headline が無い`);
      continue;
    }
    const item: AgentItem = { url, headline };
    const who = text(e.who, MAX_WHO);
    if (who) item.who = who;
    const quiz = (e.quiz ?? {}) as Record<string, unknown>;
    const question = text(quiz.question, MAX_QUIZ);
    const answer = text(quiz.answer, MAX_QUIZ);
    if (question && answer) item.quiz = { question, answer };
    items.push(item);
  }

  const names: Record<string, string> = {};
  const rawNames = (data as { names?: unknown }).names;
  if (rawNames && typeof rawNames === 'object') {
    for (const [site, name] of Object.entries(rawNames as Record<string, unknown>)) {
      const clean = text(name, MAX_NAME);
      if (clean) names[site.toLowerCase().replace(/^www\./, '')] = clean;
    }
  }
  return { page: { names, items }, problems };
}

// ---------------------------------------------------------------------------
// 号外が読んだもの
// ---------------------------------------------------------------------------

/** 読んだページかフィード1つ。どのサイトのセクションに入るかの元。 */
export interface PageSource {
  /** 頼んだ URL。 */
  url: string;
  /** www. を取ったホスト名。転送されたら、着いた先。 */
  site: string;
  title: string;
  kind?: 'feed';
  /** 使う人が「必ず読むページ」に貼ったもの。 */
  pinned: boolean;
  /** そのページから、号外が自分で抜き出した記事。 */
  items: CatalogItem[];
}

/**
 * サイトの名前の決め方。AI が付けた名前、無ければ、そのサイトのフィードの題名、無ければ、ホスト名。
 * 紙面の見出しと、設定の札（pinned-info.ts）が、同じ名前を出すために、1か所で決める。
 */
export function siteNamer(agent: AgentPage, sources: PageSource[]): (site: string) => string {
  return (site) => agent.names[site] || sources.find((s) => s.site === site && s.kind === 'feed')?.title || site;
}

/** 枠のセクションの鍵の頭。ホスト名には「:」が入らないので、サイトの鍵と重ならない。 */
const GROUP_KEY = 'group:';

/** www. を取ったホスト名。URL でなければ空。 */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * 日時が、紙面に載せられないほど古いか（FRESH_DAYS より前）。日時が無いか読めなければ、古いとしない。
 * 新しさの決まりは、号外のこの1か所だけが持つ。フィードを AI に渡す前に抜くとき（lib/feed.ts）も、これを使う。
 */
export function isTooOld(date: string | undefined, now: Date): boolean {
  const time = date ? Date.parse(date) : NaN;
  return !Number.isNaN(time) && now.getTime() - time > FRESH_DAYS * DAY_MS;
}

/**
 * 同じ記事かを比べるための形。末尾の / は見ない。http と https 以外は null。
 * AI が写した URL と、号外が読んだ URL を、この形で突き合わせる。
 *
 * # より後ろも比べる。更新履歴のように、1つのページの中で `#2-1-330` のような印で記事が分かれるサイトがある。
 * 見ないと、毎日の新しい版を「前に載せた同じ記事」とみなし、初めて載せた日から FRESH_DAYS 日で消してしまう。
 * AI は URL を1文字も変えずに写す（指示文）ので、# まで比べても、突き合わせは外れない。
 * 開くページを決める所（pinned.ts の canonicalUrl）は、# を見ない。#a も #b も、開けば同じページだから。
 */
export function urlKey(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 画面に出すもの
// ---------------------------------------------------------------------------

export interface PageEntry {
  url: string;
  headline: string;
  who?: string;
  /** 記事の絵か、投稿した人の顔（https だけ）。無ければ、画面がサイトのアイコンを出す。 */
  image?: string;
  /** image が、投稿した人の顔。丸く出す。 */
  person?: boolean;
  site: string;
  siteName: string;
  /** 日付が確かめられ、この FRESH_DAYS 日のもので、前の日までに載せていない。 */
  fresh: boolean;
}

export interface PageSection {
  /** セクションを見分ける鍵。サイトごとのセクションは、www. を取ったホスト名。枠のセクションは「group:番号」。 */
  site: string;
  name: string;
  items: PageEntry[];
  /** 枠のセクションのときだけ。載せた記事が来たサイト（載せた順）。見出しに、アイコンを並べる。 */
  sites?: string[];
}

export interface QuizEntry {
  url: string;
  site: string;
  siteName: string;
  question: string;
  answer: string;
}

/** 保存して、新しいタブが描く紙面。 */
export interface PageModel {
  version: 2;
  builtAt: string;
  top: PageEntry[];
  sections: PageSection[];
  quiz: QuizEntry[];
}

export interface BuildPageInput {
  agent: AgentPage;
  sources: PageSource[];
  /** 必ず読むページ。貼った順。 */
  pinned: string[];
  /** 枠。入っているページの記事は、サイトごとではなく、枠ごとの1つのセクションにまとめる。 */
  groups?: PinnedGroup[];
  /** 履歴のサイト。よく見る順。 */
  historyOrder: string[];
  /** 前の日までに載せた記事（urlKey の形）と、初めて載せてから何日たったか（shownDaysAgo）。 */
  previous: Map<string, number>;
  now: Date;
}

/**
 * AI の判断と、号外が読んだ事実から、紙面を組み立てる。捨てた記事は、理由と一緒に返す。
 *
 * - セクションはサイトごと。並びは、貼ったサイト（貼った順）、履歴のサイト（よく見る順）、そのほか（読んだ順）。
 * - 枠に入れたページの記事は、枠ごとの1つのセクションにまとめる。枠の場所は、中の最初のページを貼った場所。
 *   まとめるのは、読んだページの単位。同じサイトでも、枠に入れていないページの記事は、サイトのセクションに出る。
 *   記事の選び方（新しい記事が先、MAX_ITEMS_PER_SECTION 件まで）は、サイトのセクションと同じ。
 * - 同じ記事が2つのセクションのページにあれば、両方のセクションに出す。
 * - セクションの中は、新しい記事が先（AI の順）、そのあとに日付の無い記事と前に載せた記事（AI の順）。MAX_ITEMS_PER_SECTION 件まで。
 * - 日付が確かめられて、FRESH_DAYS 日より古いものは載せない。
 * - 前に載せた記事は、初めて載せた日から FRESH_DAYS 日たったら載せない。日付の無い記事も、これで消える。
 * - 今日の3本は、新しい記事のうち、AI の順で先の3つ。
 * - クイズは、各セクションの1位が新しく、AI がクイズを付けていたときだけ。
 *
 * repeated は、前に載せた記事が紙面に何件出たか。同じ記事ばかり並んで、新しい記事が押し出されていないかを、記録で見る。
 */
export function buildPageModel(input: BuildPageInput): { page: PageModel; dropped: string[]; repeated: number } {
  const { agent, sources, now } = input;
  const dropped: string[] = [];

  // 枠に入れたページは、頼んだ URL で見分ける。転送されて別のサイトに着いても、貼った URL の枠に入る。
  const groups = input.groups ?? [];
  const groupOfUrl = new Map<string, number>();
  groups.forEach((group, gi) => {
    for (const url of group.urls) {
      const key = canonicalUrl(url);
      if (!groupOfUrl.has(key)) groupOfUrl.set(key, gi);
    }
  });
  const groupKey = (gi: number) => `${GROUP_KEY}${gi}`;
  /** そのページの記事が入るセクション。枠に入れたページなら枠、そうでなければサイト。 */
  const sectionOf = (source: PageSource): string => {
    const gi = groupOfUrl.get(canonicalUrl(source.url));
    return gi === undefined ? source.site : groupKey(gi);
  };

  // 読んだ記事を、urlKey で引けるようにする。同じ記事がいくつかのページにあれば、セクションごとに1つ覚える。
  const found = new Map<string, Array<{ source: PageSource; item: CatalogItem }>>();
  for (const source of sources) {
    for (const item of source.items) {
      const key = urlKey(item.url);
      if (!key) continue;
      const list = found.get(key) ?? [];
      if (!list.some((hit) => sectionOf(hit.source) === sectionOf(source))) list.push({ source, item });
      found.set(key, list);
    }
  }

  const nameOf = siteNamer(agent, sources);

  const bySection = new Map<string, { fresh: PageEntry[]; rest: PageEntry[] }>();
  const quizFor = new Map<string, AgentItem['quiz']>();
  const seen = new Set<string>();
  const freshInOrder: PageEntry[] = [];

  for (const item of agent.items) {
    const key = urlKey(item.url);
    const hits = key ? found.get(key) : undefined;
    if (!key || !hits) {
      dropped.push(`読んだページに無い URL：${item.url}`);
      continue;
    }
    if (seen.has(key)) continue; // AI が同じ記事を2回書いた
    seen.add(key);

    // 日時と絵は、どのページにあったものでもよい。絵のある方を先に使う。
    const date = hits.map((h) => h.item.date).find(Boolean);
    const withImage = hits.find((h) => h.item.image?.startsWith('https://'));
    if (isTooOld(date, now)) {
      dropped.push(`${FRESH_DAYS}日より古い：${item.url}`);
      continue;
    }
    const shownAgo = input.previous.get(key);
    if (shownAgo !== undefined && shownAgo >= FRESH_DAYS) {
      dropped.push(`載せてから${FRESH_DAYS}日たった：${item.url}`);
      continue;
    }
    const time = date ? Date.parse(date) : NaN;
    const dated = !Number.isNaN(time) && time <= now.getTime() + CLOCK_SKEW_MS;
    const fresh = dated && shownAgo === undefined;
    if (item.quiz) quizFor.set(key, item.quiz);

    let first: PageEntry | undefined;
    for (const { source } of hits) {
      const entry: PageEntry = {
        url: item.url,
        headline: item.headline,
        ...(item.who ? { who: item.who } : {}),
        ...(withImage ? { image: withImage.item.image } : {}),
        ...(withImage?.item.person ? { person: true } : {}),
        site: source.site,
        siteName: nameOf(source.site),
        fresh,
      };
      const section = sectionOf(source);
      const bucket = bySection.get(section) ?? { fresh: [], rest: [] };
      (fresh ? bucket.fresh : bucket.rest).push(entry);
      bySection.set(section, bucket);
      first ??= entry;
    }
    if (fresh && first) freshInOrder.push(first);
  }

  // セクションの並び。
  const rank = (list: string[]) => new Map(list.map((site, i) => [site, i] as const));
  // 貼ったページは、枠に入っていれば枠の場所、そうでなければサイトの場所を取る。
  const pinnedRank = rank([
    ...new Set(
      input.pinned
        .map((url) => {
          const gi = groupOfUrl.get(canonicalUrl(url));
          return gi === undefined ? siteOf(url) : groupKey(gi);
        })
        .filter(Boolean),
    ),
  ]);
  const historyRank = rank(input.historyOrder.map((d) => d.toLowerCase().replace(/^www\./, '')));
  const readRank = rank([...new Set(sources.map((s) => s.site))]);
  const order = (site: string): [number, number] =>
    pinnedRank.has(site)
      ? [0, pinnedRank.get(site)!]
      : historyRank.has(site)
        ? [1, historyRank.get(site)!]
        : [2, readRank.get(site) ?? Number.MAX_SAFE_INTEGER];

  const sections: PageSection[] = [...bySection.entries()]
    .map(([key, bucket]) => {
      const items = [...bucket.fresh, ...bucket.rest].slice(0, MAX_ITEMS_PER_SECTION);
      const group = key.startsWith(GROUP_KEY) ? groups[Number(key.slice(GROUP_KEY.length))] : undefined;
      if (!group) return { site: key, name: nameOf(key), items };
      return { site: key, name: text(group.name, MAX_NAME) || key, items, sites: [...new Set(items.map((e) => e.site))] };
    })
    .sort((a, b) => {
      const [ga, ia] = order(a.site);
      const [gb, ib] = order(b.site);
      return ga - gb || ia - ib;
    });

  const shownKeys = sections.flatMap((s) => s.items.map((e) => urlKey(e.url)));
  const shown = new Set(shownKeys);
  const top = freshInOrder.filter((e) => shown.has(urlKey(e.url))).slice(0, TOP_COUNT);
  const repeated = shownKeys.filter((key) => key && input.previous.has(key)).length;

  const quiz: QuizEntry[] = [];
  for (const section of sections) {
    const head = section.items[0];
    const q = head?.fresh ? quizFor.get(urlKey(head.url)!) : undefined;
    // アイコンを借りる先は、記事のサイト。枠のセクションには、サイトが1つではないため。
    if (head && q) quiz.push({ url: head.url, site: head.site, siteName: section.name, ...q });
  }

  return { page: { version: 2, builtAt: now.toISOString(), top, sections, quiz }, dropped, repeated };
}

// ---------------------------------------------------------------------------
// 前の日までに載せた記事
// ---------------------------------------------------------------------------

/** 日ごとの、載せた記事（urlKey の形）。 */
export type ShownHistory = Array<{ day: string; urls: string[] }>;

/** この時計での日付（2026-11-23）。日の境目は、使う人の時計で数える。 */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function asHistory(value: unknown): ShownHistory {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (d): d is ShownHistory[number] =>
      Boolean(d) && typeof d.day === 'string' && Array.isArray(d.urls) && d.urls.every((u: unknown) => typeof u === 'string'),
  );
}

/** 2026-11-23 の形の日付を、日の番号にする。時計の切り替え（夏時間）に左右されないよう、世界標準時で数える。 */
function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!) / DAY_MS;
}

/**
 * 前の日までに載せた記事と、初めて載せてから何日たったか（きのう初めて載せたなら 1）。
 * 今日の分は入れない（今日の作り直しで、今日の記事が下がらないように）。
 */
export function shownDaysAgo(history: unknown, now: Date): Map<string, number> {
  const today = localDay(now);
  const shown = new Map<string, number>();
  // 古い日から読むので、同じ記事が何日も載っていたら、初めて載せた日が残る。
  const earlier = asHistory(history)
    .filter((d) => d.day < today)
    .sort((a, b) => a.day.localeCompare(b.day));
  for (const { day, urls } of earlier) {
    const days = dayNumber(today) - dayNumber(day);
    for (const url of urls) if (!shown.has(url)) shown.set(url, days);
  }
  return shown;
}

/** 今日載せた記事を足し、古い日を捨てる。 */
export function rememberShown(history: unknown, page: PageModel, now: Date): ShownHistory {
  const today = localDay(now);
  const urls = page.sections.flatMap((s) => s.items.map((e) => urlKey(e.url))).filter((k): k is string => Boolean(k));
  const kept = asHistory(history).filter((d) => d.day !== today);
  const todays = asHistory(history).find((d) => d.day === today)?.urls ?? [];
  return [...kept, { day: today, urls: [...new Set([...todays, ...urls])] }]
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-SHOWN_DAYS_KEPT);
}
