import { dayNumber, localDay, urlKey, type AgentPage, type KeptPosts, type KnownHeadlines, type PageSource } from './page-model';
import { canonicalUrl } from './pinned';
import type { CatalogItem } from './types';

/**
 * 見出しの記憶。AI がフィードの記事に書いた日本語の見出しを、号外が覚えておく。
 *
 * なぜ覚えるか。
 * - 覚えていなければ、古い記事を紙面に出すたびに、同じ記事をもう一度 AI に読ませることになる。
 *   覚えておけば、AI に渡すのは「まだ見出しの無い記事」だけで済む（feed-plan.ts）。
 * - きのうと同じ記事には、きのうと同じ見出しが出る。「前に見た記事だ」と、ひと目で分かる。
 *
 * 必ず読むページ（SNS のリストなど）の投稿も、同じ所に覚える。フィードと違い、投稿は流れてページから消えるので、
 * 見出しだけでなく、URL と絵も覚える（post）。新しい投稿の少ない日に、紙面の席を埋めるため。
 *
 * 「載せた日の記録」（page-model.ts の shownHistory）とは、別に持つ。
 * あちらは「紙面に出したか」、こちらは「見出しを書いてあるか」。見出しを書いたが、席が無くて出なかった記事がある。
 *
 * 覚える単位は、セクションでも枠でもなく、出どころ（貼ったフィードかページの URL）。
 * 枠を作り直しても、札を並べ替えても、見出しは残る。
 *
 * ここは計算だけ。chrome も node:* も読み込まないので、Chrome の外で試せる。
 */

/** 出どころ1つにつき、覚えておく見出しの数。フィード1つから読む記事の数（30）と、そろえてある。 */
export const MAX_HEADLINES_PER_SOURCE = 30;
/** この日数、読まなかった出どころのことは、丸ごと忘れる。貼るのをやめたフィードの分が、いつまでも残らないように。 */
export const HEADLINE_SOURCE_DAYS = 30;

export interface RememberedHeadline {
  headline: string;
  /** 人の投稿のときだけ。 */
  who?: string;
  /** 見出しを書いた日（使う人の時計で、2026-12-07 の形）。 */
  day: string;
  /** 記事の日時。新しい30件を選ぶときに使う。 */
  date?: string;
  /** フィードでないページの投稿だけ。ページから消えたあとも、紙面に出すための事実。 */
  post?: Pick<CatalogItem, 'url' | 'image' | 'person'>;
}

export interface HeadlineSource {
  /** 最後に、この出どころを読んだ日。 */
  readDay: string;
  /** 鍵は、記事の URL を urlKey の形にしたもの。 */
  items: Record<string, RememberedHeadline>;
}

/** 鍵は、出どころの URL を canonicalUrl の形にしたもの。 */
export type HeadlineMemory = Record<string, HeadlineSource>;

const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** 保存してあった投稿の事実。http と https の URL だけを通す。 */
function readPost(value: unknown): RememberedHeadline['post'] {
  const { url, image, person } = (value ?? {}) as Partial<CatalogItem>;
  if (typeof url !== 'string' || !urlKey(url)) return undefined;
  return {
    url,
    ...(typeof image === 'string' && image.startsWith('https://') ? { image } : {}),
    ...(person === true ? { person } : {}),
  };
}

/** 保存してあったもの。形が崩れている所は、無いものとして扱う。 */
export function readHeadlines(saved: unknown): HeadlineMemory {
  const memory: HeadlineMemory = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return memory;
  for (const [sourceUrl, value] of Object.entries(saved)) {
    const { readDay, items } = (value ?? {}) as Partial<HeadlineSource>;
    if (!isDay(readDay) || !items || typeof items !== 'object' || Array.isArray(items)) continue;
    const kept: HeadlineSource['items'] = {};
    for (const [key, entry] of Object.entries(items)) {
      const { headline, who, day, date, post: savedPost } = (entry ?? {}) as Partial<RememberedHeadline>;
      if (typeof headline !== 'string' || !headline || !isDay(day)) continue;
      const post = readPost(savedPost);
      kept[key] = {
        headline,
        ...(typeof who === 'string' && who ? { who } : {}),
        day,
        ...(typeof date === 'string' && date ? { date } : {}),
        ...(post ? { post } : {}),
      };
    }
    memory[sourceUrl] = { readDay, items: kept };
  }
  return memory;
}

/** その出どころの、その記事について、覚えている見出し。無ければ undefined。 */
export function rememberedHeadline(memory: HeadlineMemory, sourceUrl: string, key: string): RememberedHeadline | undefined {
  const sourceKey = canonicalUrl(sourceUrl);
  // 自分で持っている鍵だけを見る。「constructor」のような、初めからある名前を拾わない。
  const source = Object.hasOwn(memory, sourceKey) ? memory[sourceKey] : undefined;
  return source && Object.hasOwn(source.items, key) ? source.items[key] : undefined;
}

/** 紙面を組み立てる所（page-model.ts）に渡す、引き方。 */
export function headlineLookup(memory: HeadlineMemory): KnownHeadlines {
  return (sourceUrl, key) => rememberedHeadline(memory, sourceUrl, key);
}

/** 紙面を組み立てる所（page-model.ts）に渡す、覚えている投稿の引き方。 */
export function keptPosts(memory: HeadlineMemory): KeptPosts {
  return (sourceUrl) => {
    const sourceKey = canonicalUrl(sourceUrl);
    const source = Object.hasOwn(memory, sourceKey) ? memory[sourceKey] : undefined;
    return Object.values(source?.items ?? {}).flatMap(({ post, date }) => (post && date ? [{ ...post, date }] : []));
  };
}

/**
 * 前の日までに、見出しを書いてあるか。書いてあれば、今日はもう AI に渡さない。
 *
 * 今日書いた見出しは、数えない。同じ日に作り直したとき（設定を保存すると、必ず作り直しが走る）、
 * 今日の記事をもう一度 AI に渡すため。渡さないと、作り直した紙面で、今日の3本とクイズが空になる。
 * 渡すのは、見出しの無い記事を先に入れて、残った枠の分（feed-plan.ts）。
 * 「載せた日の記録」が、今日の分を数えないのと同じ形（page-model.ts の shownDaysAgo）。
 */
export function headlinedBefore(entry: RememberedHeadline | undefined, now: Date): boolean {
  return Boolean(entry) && entry!.day < localDay(now);
}

/**
 * 作り終わったときに、覚え直す。
 *
 * - 覚えるのは、AI が今日書いた見出しだけ。AI が書かなかった記事は覚えない。
 *   覚えなければ、その記事は「見出しの無い記事」のままで、次の回にもう一度 AI に渡る。
 * - フィードでないページは、必ず読むページの、日時のある記事だけ。日時が無いと、いつの投稿かを出せず、並べられない。
 * - 出どころごとに、新しい MAX_HEADLINES_PER_SOURCE 件まで。今日の窓に入っている記事を、先に残す。
 * - HEADLINE_SOURCE_DAYS 日、読まなかった出どころは、丸ごと忘れる。
 */
export function rememberHeadlines(
  saved: unknown,
  input: { sources: PageSource[]; agent: AgentPage; now: Date },
): HeadlineMemory {
  const today = localDay(input.now);
  const written = new Map<string, AgentPage['items'][number]>();
  for (const item of input.agent.items) {
    const key = urlKey(item.url);
    if (key && !written.has(key)) written.set(key, item);
  }

  const next: HeadlineMemory = {};
  for (const [sourceKey, source] of Object.entries(readHeadlines(saved))) {
    // 今日読まなかった出どころは、そのまま持ち越す。長く読んでいなければ、忘れる。
    if (dayNumber(today) - dayNumber(source.readDay) <= HEADLINE_SOURCE_DAYS) next[sourceKey] = source;
  }

  for (const source of input.sources) {
    const feed = source.kind === 'feed';
    if (!feed && !source.pinned) continue;
    const sourceKey = canonicalUrl(source.url);
    const items: HeadlineSource['items'] = { ...(Object.hasOwn(next, sourceKey) ? next[sourceKey]!.items : {}) };
    const inWindow = new Set<string>();
    for (const item of source.items) {
      const key = urlKey(item.url);
      if (!key || (!feed && !item.date)) continue;
      if (feed) inWindow.add(key);
      const wrote = written.get(key);
      if (!wrote) continue;
      items[key] = {
        headline: wrote.headline,
        ...(wrote.who ? { who: wrote.who } : {}),
        day: today,
        ...(item.date ? { date: item.date } : {}),
        ...(feed
          ? {}
          : { post: { url: item.url, ...(item.image ? { image: item.image } : {}), ...(item.person ? { person: true } : {}) } }),
      };
    }
    if (!feed && !Object.keys(items).length) continue;
    // 新しい順。日時の無い記事は、見出しを書いた日で比べる。今日の窓に入っている記事は、先に残す。
    const age = (entry: RememberedHeadline) => entry.date ?? entry.day;
    const kept = Object.entries(items)
      .sort(([ka, a], [kb, b]) => Number(inWindow.has(kb)) - Number(inWindow.has(ka)) || age(b).localeCompare(age(a)))
      .slice(0, MAX_HEADLINES_PER_SOURCE);
    next[sourceKey] = { readDay: today, items: Object.fromEntries(kept) };
  }
  return next;
}
