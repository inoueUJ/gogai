import { canonicalUrl, type PinnedGroup } from './pinned';
import type { CatalogItem } from './types';

/**
 * 紙面の形を決める。docs/page-design.md の決まりを、ここでコードにする。
 *
 * 役目の分け方：AI が書くのは判断（衝撃度の順、見出し、クイズ。開いたページでは、どの記事か）だけ。
 * URL が本当に読んだページにあるか、日時、絵、どのサイトのセクションか、どの記事を何件出すか、
 * どれが「今日の3本」か、は号外がここで決める。AI の言うことを、そのまま画面に出さない。
 *
 * フィードの記事は、AI が選ばない。号外が決めた窓（feed-plan.ts）の中の記事が、全部、紙面の候補になる。
 * AI が見出しを書かなかった記事にも、号外が覚えている見出し（headlines.ts）か、元の題を出す。
 *
 * chrome も node:* も読み込まないので、Chrome の外で試せる（harness/page-model.test.ts）。
 */

/** 1つのセクションに出す記事の数。貼れるものを増やしたので、1つのセクションは短くした（6から5）。 */
export const MAX_ITEMS_PER_SECTION = 5;
/**
 * 人の投稿が並ぶページ（SNS のリストなど）1つから、AI が書く投稿の上限。
 * 席（MAX_ITEMS_PER_SECTION）より多いのは、余った分を号外が覚えておき、投稿の少ない日の席を埋めるため。
 */
export const MAX_POSTS_PER_TIMELINE = 8;
/** 一番上に出す数。 */
export const TOP_COUNT = 3;
/**
 * 記事を「新しい」と数える日数。日時のある記事は出た時から、前に載せた記事は初めて載せた日から数える。
 * 24時間では、週末をはさんだ月曜に、会社のブログの記事（金曜に出た）が全部消えた（docs/page-design.md）。
 *
 * これを過ぎた記事は、出どころで扱いが分かれる。
 * - AI が履歴から選んで開いたページの記事と、日時の無い記事：載せない。
 * - 必ず読むページの、日時のある記事（SNS の投稿など）と、フィードの記事：捨てない。新しい記事が足りないセクションの、残りの席を埋める（薄く、日付つきで出す）。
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
  /**
   * そのページから、号外が自分で抜き出した記事。
   * フィードでは、号外が決めた窓に入った記事（feed-plan.ts）。AI に渡さなかった記事も入っている。
   */
  items: CatalogItem[];
  /** フィードのときだけ。今回、AI に渡した記事（urlKey の形）。items の一部。 */
  given?: string[];
}

/**
 * サイトの名前の決め方。AI が今日付けた名前、無ければ、前に作ったときの名前（remembered）、
 * 無ければ、そのサイトのフィードの題名、無ければ、ホスト名。
 * 紙面の見出しと、設定の札（pinned-info.ts）が、同じ名前を出すために、1か所で決める。
 *
 * 前の名前を見るのは、フィードに新しい記事が無い日があるから。その日、AI はそのフィードを読まず、名前も書かない。
 * 見ないと、セクションの見出しが、日によって、AI の付けた名前とフィードの題名を行き来する。
 */
export function siteNamer(
  agent: AgentPage,
  sources: PageSource[],
  remembered: Record<string, string> = {},
): (site: string) => string {
  return (site) =>
    agent.names[site] ||
    (Object.hasOwn(remembered, site) ? remembered[site] : '') ||
    sources.find((s) => s.site === site && s.kind === 'feed')?.title ||
    site;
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

/** 読んだページやフィードの、サイト。転送されたら、着いた先。 */
export function sourceSite(url: string, finalUrl?: string): string {
  return siteOf(finalUrl ?? url) || siteOf(url);
}

/**
 * 読んだページやフィードの記事が、どのセクションに入るかを決める関数を作る。
 * 枠に入れたページなら枠（group:番号）、そうでなければサイト。
 * 枠は、頼んだ URL で見分ける。転送されて別のサイトに着いても、貼った URL の枠に入る。
 *
 * 紙面の組み立て（buildPageModel）と、フィードの窓（feed-plan.ts）が、同じ分け方をするために、1か所で決める。
 * 分け方がずれると、窓は5件そろえたのに、紙面では2つのセクションに割れる。
 */
export function sectionKeys(groups: PinnedGroup[] = []): (source: { url: string; site: string }) => string {
  const groupOfUrl = new Map<string, number>();
  groups.forEach((group, gi) => {
    for (const url of group.urls) {
      const key = canonicalUrl(url);
      if (!groupOfUrl.has(key)) groupOfUrl.set(key, gi);
    }
  });
  return (source) => {
    const gi = groupOfUrl.get(canonicalUrl(source.url));
    return gi === undefined ? source.site : `${GROUP_KEY}${gi}`;
  };
}

/**
 * 日時が、新しいと数えられないほど古いか（FRESH_DAYS より前）。日時が無いか読めなければ、古いとしない。
 * 新しさの決まりは、号外のこの1か所だけが持つ。フィードの窓を切るとき（feed-plan.ts）も、これを使う。
 */
export function isTooOld(date: string | undefined, now: Date): boolean {
  const time = date ? Date.parse(date) : NaN;
  return !Number.isNaN(time) && now.getTime() - time > FRESH_DAYS * DAY_MS;
}

/**
 * 確かめられた日時だけを返す。読めない日時と、先の日時は、無いものとして扱う（時計のずれの分までは受け取る）。
 *
 * 先の日時を書くフィードがある（時差の符号のまちがい、いつも一番上に置きたい記事の「2099年」）。
 * そのまま信じると、その記事が、新しい順の先頭にいつまでも居座る。日時の無い記事と同じ扱いにする。
 */
export function knownDate(date: string | undefined, now: Date): string | undefined {
  const time = date ? Date.parse(date) : NaN;
  return !Number.isNaN(time) && time <= now.getTime() + CLOCK_SKEW_MS ? date : undefined;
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
  /** 記事の日時（世界標準時の ISO の形）。確かめられたときだけ。先の日時は入れない。 */
  date?: string;
  /**
   * 前の日までに載せた記事か、FRESH_DAYS 日より古い記事。新しい記事が足りない席を埋めている。
   * 画面は、薄くして、日付を出す。新しい記事（まだ載せていない記事）には付かない。
   */
  past?: boolean;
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
  /** 号外が覚えている見出し（headlines.ts）。フィードの記事で、今日 AI が書かなかったものに使う。 */
  headlines?: KnownHeadlines;
  /** 号外が覚えている投稿（headlines.ts）。必ず読むページで、新しい投稿が足りない席を埋める。 */
  keptPosts?: KeptPosts;
  /** 前に作ったときの、サイトの名前（pinned-info.ts）。今日 AI が名前を書かなかったサイトに使う。 */
  names?: Record<string, string>;
  now: Date;
}

/**
 * 号外が覚えている見出しを引く。出どころ（フィードの URL）と、記事（urlKey の形）で。
 * 覚え方は headlines.ts にある。ここは、引き方の形だけを決める（page-model.ts が headlines.ts を読み込まないように）。
 */
export type KnownHeadlines = (sourceUrl: string, key: string) => { headline: string; who?: string } | undefined;

/**
 * 必ず読むページ（フィードでないもの）の URL で、前に AI が見出しを書いた投稿を引く。
 * 投稿は、流れてページから消える。だから、見出しだけでなく、URL と日時と絵も覚えておいたものが返る。
 */
export type KeptPosts = (sourceUrl: string) => CatalogItem[];

export interface BuiltPage {
  page: PageModel;
  /** 捨てた記事と、その理由。 */
  dropped: string[];
  /** 前の日までに載せた記事が、紙面に何件出たか。 */
  repeated: number;
  /** 元の題のまま出した記事の数。AI が見出しを書き漏らしたか、まだ AI に渡していない記事。 */
  untitled: number;
  /** フィードの記事を、AI に何件渡し、そのうち何件に AI が見出しを書いたか。 */
  feeds: { given: number; written: number };
}

/** 小さい方が先。無いものは後ろ。 */
const smallerFirst = (a: number | undefined, b: number | undefined): number =>
  a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : a - b;

/** 大きい方が先。無いものは後ろ。 */
const largerFirst = (a: number | undefined, b: number | undefined): number =>
  a === b ? 0 : a === undefined ? 1 : b === undefined ? -1 : b - a;

/**
 * AI の判断と、号外が読んだ事実から、紙面を組み立てる。捨てた記事は、理由と一緒に返す。
 *
 * セクション
 * - セクションはサイトごと。並びは、貼ったサイト（貼った順）、履歴のサイト（よく見る順）、そのほか（読んだ順）。
 * - 枠に入れたページの記事は、枠ごとの1つのセクションにまとめる。枠の場所は、中の最初のページを貼った場所。
 *   まとめるのは、読んだページの単位。同じサイトでも、枠に入れていないページの記事は、サイトのセクションに出る。
 * - 同じ記事が2つのセクションのページにあれば、両方のセクションに出す。
 *
 * 候補（どの記事が、席を取り合うか）
 * - フィードの記事：号外が決めた窓の中の記事の全部。AI が書いたかどうかは問わない。古くても、前に載せていても、捨てない。
 * - 開いたページの記事：AI が書いたものだけ。FRESH_DAYS 日より古いものと、初めて載せた日から FRESH_DAYS 日たったものは載せない。
 * - 必ず読むページの、日時のある記事（SNS の投稿など）：AI が今日書いたものと、前に書いて号外が覚えているもの（keptPosts）。
 *   古くても、前に載せていても、捨てない。どの投稿に中身があるかは AI が選び、足りない席だけを号外が埋める。
 *   AI が使える記事を1件も書かなかった回は、覚えている投稿を使わない（AI の失敗を、古い投稿の紙面で隠さない）。
 *
 * 見出し
 * - AI が今日書いた見出し。無ければ、号外が覚えている見出し。それも無ければ、元の題（untitled に数える）。
 *
 * セクションの MAX_ITEMS_PER_SECTION 席
 * 1. まだ載せていない記事（前の日までに載せておらず、古くもない）。
 *    並びは、日付の確かめられた記事が先。次に、今日 AI が付けた順位。順位の無い記事は、新しい順。
 *    セクションに出どころが2つ以上あれば、まだ載せていない記事のある出どころから、1件ずつ先に席を取る。
 *    細かい知らせの多いフィードが、同じ枠のほかのフィードを押し出さないように。
 * 2. 席が余れば、前の日までに載せた記事と、古い記事（past）。新しい順。日付の無い記事は後ろ。
 *
 * 今日の3本とクイズ
 * - 今日の3本は、新しい記事（fresh）のうち、今日 AI が順位を付けたもの。順位の先の3つ。
 * - クイズは、各セクションの1位が新しく、AI がクイズを付けていたときだけ。
 *
 * 紙面を作らないとき（セクションが空の紙面を返す。呼んだ側が失敗にして、前の紙面を残す）
 * - 載せられる記事が1つも無い。
 * - フィードの記事を AI に渡したのに、渡した記事に、AI が見出しを1件も書かなかった（AI の失敗）。
 *   ほかのサイトの記事を書いていても、作らない。作ると、渡した記事が、元の題のまま、順位も無く並んだ紙面で、前の紙面を上書きする。
 *   しかも、その記事を「載せた」と数えるので、次の日には、新しい記事として出ないまま、前に載せた記事として薄く出る。
 *   渡した記事のうち、1件でも書いていれば、作る。書き漏らした記事は、元の題で出て、次の回にまた渡る。
 *   渡す記事が無かった日（どのフィードにも新しい記事が無い日）は、これに当たらない。覚えている見出しだけで、紙面を作る。
 *
 * repeated は、前に載せた記事が紙面に何件出たか。
 */
export function buildPageModel(input: BuildPageInput): BuiltPage {
  const { agent, sources, now } = input;
  const dropped: string[] = [];
  const groups = input.groups ?? [];
  const sectionOf = sectionKeys(groups);
  const nameOf = siteNamer(agent, sources, input.names);

  // AI が今日書いたもの。urlKey で引く。順位は、書いた順（衝撃度の高い順）。同じ記事を2回書いていたら、先の方を使う。
  const written = new Map<string, { item: AgentItem; rank: number }>();
  agent.items.forEach((item, rank) => {
    const key = urlKey(item.url);
    if (key && !written.has(key)) written.set(key, { item, rank });
  });

  // 号外が読んだ記事を、urlKey で引けるようにする。AI が写した URL が、ここに無ければ捨てる。
  const found = new Map<string, CatalogItem[]>();
  for (const source of sources) {
    for (const item of source.items) {
      const key = urlKey(item.url);
      if (!key) continue;
      const list = found.get(key) ?? [];
      list.push(item);
      found.set(key, list);
    }
  }
  for (const item of agent.items) {
    const key = urlKey(item.url);
    if (key && found.has(key)) continue;
    dropped.push(`読んだページに無い URL：${item.url}`);
    // 覚えている投稿の URL でも、今日のページに無ければ、今日 AI が選んだものとは数えない。
    if (key) written.delete(key);
  }

  // 必ず読むページごとの、覚えている投稿。今日のページから流れて消えたものも、事実（日時と絵）ごと持っている。
  const keptOf = (source: PageSource): CatalogItem[] =>
    source.pinned && source.kind !== 'feed' && written.size > 0 ? (input.keptPosts?.(source.url) ?? []) : [];
  const kept = new Map<string, CatalogItem>();
  for (const source of sources) {
    for (const item of keptOf(source)) {
      const key = urlKey(item.url);
      if (key && !kept.has(key)) kept.set(key, item);
    }
  }

  /** 記事の事実。日時と絵は、どのページにあったものでもよい。絵のある方を先に使う。 */
  interface Facts {
    date?: string;
    pictured?: CatalogItem;
    /** 初めて載せてから何日たったか。前の日までに載せていなければ、無し。 */
    shownAgo?: number;
    old: boolean;
  }
  const facts = new Map<string, Facts>();
  const factsOf = (key: string): Facts => {
    const known = facts.get(key);
    if (known) return known;
    const post = kept.get(key);
    const hits = [...(found.get(key) ?? []), ...(post ? [post] : [])];
    const date = hits.map((hit) => knownDate(hit.date, now)).find(Boolean);
    const fact: Facts = {
      ...(date ? { date } : {}),
      pictured: hits.find((hit) => hit.image?.startsWith('https://')),
      shownAgo: input.previous.get(key),
      old: isTooOld(date, now),
    };
    facts.set(key, fact);
    return fact;
  };

  // 候補を、セクションごとに集める。同じ記事が、同じセクションの2つの出どころにあれば、先の出どころのものとする。
  interface Candidate {
    key: string;
    item: CatalogItem;
    source: PageSource;
    /** 出どころの番号（読んだ順）。 */
    order: number;
    feed: boolean;
  }
  const bySection = new Map<string, Map<string, Candidate>>();
  const consider = (source: PageSource, order: number, feed: boolean) => {
    const section = sectionOf(source);
    for (const item of source.items) {
      const key = urlKey(item.url);
      // 開いたページには、記事でないリンクも並ぶ。だから、AI が書いたものだけを候補にする。
      if (!key || (!feed && !written.has(key))) continue;
      const candidates = bySection.get(section) ?? new Map<string, Candidate>();
      if (!candidates.has(key)) candidates.set(key, { key, item, source, order, feed });
      bySection.set(section, candidates);
    }
    if (feed) return;
    for (const item of keptOf(source)) {
      const key = urlKey(item.url);
      if (!key) continue;
      const candidates = bySection.get(section) ?? new Map<string, Candidate>();
      if (!candidates.has(key)) candidates.set(key, { key, item, source, order, feed });
      bySection.set(section, candidates);
    }
  };
  // フィードを先に見る。フィードとページの両方にある記事は、フィードの記事として扱う（捨てない方の決まり）。
  sources.forEach((source, order) => {
    if (source.kind === 'feed') consider(source, order, true);
  });
  sources.forEach((source, order) => {
    if (source.kind !== 'feed') consider(source, order, false);
  });

  /** 席を取り合う記事1つ。 */
  interface Row {
    entry: PageEntry;
    key: string;
    /** 出どころの番号。 */
    order: number;
    /** 今日 AI が付けた順位。書かなかった記事には無い。 */
    rank?: number;
    time?: number;
    /** 候補に入った順。ほかが同じなら、この順。 */
    index: number;
    untitled: boolean;
  }
  /** まだ載せていない記事の並び。日付の確かめられた記事、今日の順位、新しい順。 */
  const byRank = (a: Row, b: Row) =>
    Number(b.entry.fresh) - Number(a.entry.fresh) ||
    smallerFirst(a.rank, b.rank) ||
    largerFirst(a.time, b.time) ||
    a.index - b.index;
  /** 席を埋める記事の並び。新しい順。 */
  const byDate = (a: Row, b: Row) => largerFirst(a.time, b.time) || a.index - b.index;

  // 捨てた理由は、記事ごとに1回だけ書く。同じ記事が、2つのセクションで捨てられることがある。
  const reported = new Set<string>();
  const drop = (key: string, reason: string) => {
    if (reported.has(key)) return;
    reported.add(key);
    dropped.push(reason);
  };

  const rowsOf = new Map<string, Row[]>();
  for (const [section, candidates] of bySection) {
    const unshown: Row[] = [];
    const past: Row[] = [];
    for (const candidate of candidates.values()) {
      const { key, item, source } = candidate;
      const fact = factsOf(key);
      const today = written.get(key);
      // 必ず読むページの、日時のある記事は、フィードの記事と同じく捨てない。
      if (!candidate.feed && !(source.pinned && fact.date)) {
        const url = today?.item.url ?? item.url;
        if (fact.old) {
          drop(key, `${FRESH_DAYS}日より古い：${url}`);
          continue;
        }
        if (fact.shownAgo !== undefined && fact.shownAgo >= FRESH_DAYS) {
          drop(key, `載せてから${FRESH_DAYS}日たった：${url}`);
          continue;
        }
      }

      const remembered = !today ? input.headlines?.(source.url, key) : undefined;
      const headline = today?.item.headline ?? remembered?.headline ?? text(item.title, MAX_HEADLINE);
      if (!headline) continue; // 見出しも、元の題も無い。出せない。
      const who = today ? today.item.who : remembered?.who;
      const isPast = fact.old || fact.shownAgo !== undefined;
      const entry: PageEntry = {
        url: item.url,
        headline,
        ...(who ? { who } : {}),
        ...(fact.pictured ? { image: fact.pictured.image } : {}),
        ...(fact.pictured?.person ? { person: true } : {}),
        site: source.site,
        siteName: nameOf(source.site),
        fresh: Boolean(fact.date) && !isPast,
        ...(fact.date ? { date: fact.date } : {}),
        ...(isPast ? { past: true } : {}),
      };
      const row: Row = {
        entry,
        key,
        order: candidate.order,
        ...(today ? { rank: today.rank } : {}),
        ...(fact.date ? { time: Date.parse(fact.date) } : {}),
        index: unshown.length + past.length,
        untitled: !today && !remembered,
      };
      (isPast ? past : unshown).push(row);
    }

    // 1. まだ載せていない記事。出どころごとに、一番先の1件が、先に席を取る。残りの席は、並びの順。
    unshown.sort(byRank);
    const reserved = new Set<Row>();
    const served = new Set<number>();
    for (const row of unshown) {
      if (reserved.size >= MAX_ITEMS_PER_SECTION) break;
      if (served.has(row.order)) continue;
      served.add(row.order);
      reserved.add(row);
    }
    const first = [...unshown.filter((row) => reserved.has(row)), ...unshown.filter((row) => !reserved.has(row))]
      .slice(0, MAX_ITEMS_PER_SECTION)
      // 席を取ったあとは、並びの順に戻す。1位が先頭に来る（クイズは、先頭の記事から作る）。
      .sort(byRank);
    // 2. 席が余れば、前の日までに載せた記事と、古い記事で埋める。
    const rows = [...first, ...past.sort(byDate)].slice(0, MAX_ITEMS_PER_SECTION);
    if (rows.length) rowsOf.set(section, rows);
  }

  // セクションの並び。
  const rank = (list: string[]) => new Map(list.map((site, i) => [site, i] as const));
  // 貼ったページは、枠に入っていれば枠の場所、そうでなければサイトの場所を取る。
  const pinnedRank = rank([
    ...new Set(input.pinned.map((url) => sectionOf({ url, site: siteOf(url) })).filter(Boolean)),
  ]);
  const historyRank = rank(input.historyOrder.map((d) => d.toLowerCase().replace(/^www\./, '')));
  const readRank = rank([...new Set(sources.map((s) => s.site))]);
  const order = (site: string): [number, number] =>
    pinnedRank.has(site)
      ? [0, pinnedRank.get(site)!]
      : historyRank.has(site)
        ? [1, historyRank.get(site)!]
        : [2, readRank.get(site) ?? Number.MAX_SAFE_INTEGER];

  const ordered = [...rowsOf.entries()].sort(([a], [b]) => {
    const [ga, ia] = order(a);
    const [gb, ib] = order(b);
    return ga - gb || ia - ib;
  });
  const sections: PageSection[] = ordered.map(([key, rows]) => {
    const items = rows.map((row) => row.entry);
    const group = key.startsWith(GROUP_KEY) ? groups[Number(key.slice(GROUP_KEY.length))] : undefined;
    if (!group) return { site: key, name: nameOf(key), items };
    return { site: key, name: text(group.name, MAX_NAME) || key, items, sites: [...new Set(items.map((e) => e.site))] };
  });

  const shownRows = ordered.flatMap(([, rows]) => rows);

  let given = 0;
  let writtenOfGiven = 0;
  for (const source of sources) {
    for (const key of source.given ?? []) {
      given += 1;
      if (written.has(key)) writtenOfGiven += 1;
    }
  }
  const feeds = { given, written: writtenOfGiven };

  // フィードの記事を渡したのに、渡した記事に、AI が見出しを1件も書かなかった。AI がフィードを読まなかったか、書いた URL が全部でたらめだった。
  // ほかのサイトの記事を書いていても、空の紙面を返す。このまま出すと、渡した記事が、元の題のまま、順位も無く並んだ紙面で、前の紙面を上書きする。
  if (given > 0 && writtenOfGiven === 0) {
    // 理由は、先頭に置く。記録に出すのは、先の10件だけなので（orchestrator.ts）。
    dropped.unshift(`AI が、渡したフィードの記事（${given}件）に、見出しを1件も書かなかった。この回は、紙面を作らない`);
    return {
      page: { version: 2, builtAt: now.toISOString(), top: [], sections: [], quiz: [] },
      dropped,
      repeated: 0,
      untitled: 0,
      feeds,
    };
  }

  // 今日の3本。新しい記事のうち、今日 AI が順位を付けたもの。2つのセクションに出た記事は、上のセクションの方で数える。
  const ranked = new Map<string, Row>();
  for (const row of shownRows) {
    if (row.entry.fresh && row.rank !== undefined && !ranked.has(row.key)) ranked.set(row.key, row);
  }
  const top = [...ranked.values()]
    .sort((a, b) => a.rank! - b.rank!)
    .slice(0, TOP_COUNT)
    .map((row) => row.entry);

  const quiz: QuizEntry[] = [];
  for (const [index, [, rows]] of ordered.entries()) {
    const head = rows[0];
    const q = head?.entry.fresh ? written.get(head.key)?.item.quiz : undefined;
    // アイコンを借りる先は、記事のサイト。枠のセクションには、サイトが1つではないため。
    if (head && q) quiz.push({ url: head.entry.url, site: head.entry.site, siteName: sections[index]!.name, ...q });
  }

  return {
    page: { version: 2, builtAt: now.toISOString(), top, sections, quiz },
    dropped,
    repeated: shownRows.filter((row) => input.previous.has(row.key)).length,
    untitled: shownRows.filter((row) => row.untitled).length,
    feeds,
  };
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
export function dayNumber(day: string): number {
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
