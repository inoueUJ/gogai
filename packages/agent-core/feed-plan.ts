import { headlinedBefore, rememberedHeadline, type HeadlineMemory } from './headlines';
import { MAX_ITEMS_PER_SECTION, isTooOld, knownDate, sectionKeys, sourceSite, urlKey } from './page-model';
import type { PinnedGroup } from './pinned';
import type { CatalogItem, FeedItem, ReadFeed } from './types';

/**
 * 読んだフィードから、2つのことを決める。AI は呼ばない。日時と URL を見れば決まることだけを、ここでやる。
 *
 * 1. 窓：どの記事が、紙面の候補か。セクションごとに切る。
 * 2. 渡す分：窓の中の、どの記事に、今回 AI に見出しを書いてもらうか。
 *
 * 窓と、渡す分を、分けて持つ。1つの数字にすると、記事が多く出た日に、後ろの記事が、
 * AI が読む前に日付だけで切られる。分けてあれば、今回渡せなかった記事は、窓に残り、次の回に渡る。
 *
 * 順番は「窓を切る → 見出しのある記事を抜く」。逆にすると、見出しのある記事を抜いた分だけ、
 * 毎日、フィードの奥の古い記事が窓に入ってきて、AI に渡り続ける。
 *
 * ここは計算だけ。chrome も node:* も読み込まないので、Chrome の外で試せる（harness/feed-plan.test.ts）。
 */

/**
 * 1回に、1つのセクションから AI に渡す記事の数。席（MAX_ITEMS_PER_SECTION）より多いのは、
 * AI が順位を付けて、その中から号外が席の数だけ取れるように。
 */
export const MAX_GIVEN_PER_SECTION = 8;
/**
 * 1回に、全部のフィードを合わせて AI に渡す記事の数。初めて作る日や、休み明けに、AI が書ききれる量で止めるため。
 * ふつうの日は、セクションごとの上限（MAX_GIVEN_PER_SECTION）が先に効き、ここには当たらない。
 * この数字は、本物の AI でまだ測っていない。書き漏らしが多ければ、下げる（記録の「feed headlines」の行で見る）。
 */
export const MAX_FEED_ARTICLES = 60;

/** フィード1つについて、決めたこと。 */
export interface PlannedFeed {
  /** 使う人が貼った URL。 */
  url: string;
  finalUrl: string;
  title: string;
  /** フィードが指している、サイトのページ。 */
  site?: string;
  /** 窓に入った記事。紙面の候補。新しい順で、日時の無い記事は後ろ。先の日時は、外してある。 */
  window: FeedItem[];
  /** 今回 AI に渡す記事。window の一部で、同じ並び。 */
  given: FeedItem[];
}

export interface FeedPlan {
  /** 渡されたフィードと同じ順。 */
  feeds: PlannedFeed[];
  /** 記録に出す数。window ＝ given ＋ remembered ＋ waiting。 */
  counts: {
    /** 窓に入った記事。 */
    window: number;
    /** 今回 AI に渡す記事。 */
    given: number;
    /** 見出しを覚えているので、今回は渡さない記事。前の日までに書いた記事と、今日書いた記事のうち、枠に入らなかったもの。 */
    remembered: number;
    /** 見出しが無いのに、上限に当たって、今回は渡せなかった記事。次の回に渡る。 */
    waiting: number;
  };
}

interface Candidate {
  /** フィードの番号。 */
  feed: number;
  item: FeedItem;
  key: string;
  time?: number;
  /** 号外が、見出しを覚えている。前の日までに書いたものも、今日書いたものも。 */
  headlined?: boolean;
}

function withoutDate(item: FeedItem): FeedItem {
  const copy = { ...item };
  delete copy.date;
  return copy;
}

/** いくつかの並びから、1件ずつ順に取る。max 件まで。 */
function takeInTurn<T>(lists: T[][], max: number): T[] {
  const taken: T[] = [];
  for (let round = 0; taken.length < max; round++) {
    let took = false;
    for (const list of lists) {
      if (round >= list.length || taken.length >= max) continue;
      taken.push(list[round]!);
      took = true;
    }
    if (!took) break;
  }
  return taken;
}

export function planFeeds(input: {
  /** 読めたフィード。貼った順。 */
  feeds: ReadFeed[];
  /** 枠。窓は、フィードごとではなく、紙面のセクションごとに切る。 */
  groups?: PinnedGroup[];
  headlines: HeadlineMemory;
  now: Date;
  /** 全部を合わせて渡す数。試すときだけ変える。 */
  maxGiven?: number;
}): FeedPlan {
  const { feeds, now } = input;
  const sectionOf = sectionKeys(input.groups);

  // 紙面と同じ分け方で、フィードをセクションにまとめる（page-model.ts の sectionKeys）。
  const sections = new Map<string, number[]>();
  feeds.forEach((feed, i) => {
    const section = sectionOf({ url: feed.url, site: sourceSite(feed.url, feed.finalUrl) });
    sections.set(section, [...(sections.get(section) ?? []), i]);
  });

  const windows: Candidate[][] = feeds.map(() => []);
  /** セクションごとの、AI に渡す候補。unwritten は見出しの無い記事。today は、今日見出しを書いた記事。 */
  const queues: Array<{ unwritten: Candidate[]; today: Candidate[] }> = [];

  for (const members of sections.values()) {
    // 1. 同じ記事を1つにする。先に貼ったフィードのものを残す。
    //    しないと、窓は席の数だけ切ったのに、紙面で同じ記事が1つにまとまり、席が余る。
    const seen = new Set<string>();
    const dated: Candidate[] = [];
    const undated: Candidate[][] = [];
    for (const feed of members) {
      const noDate: Candidate[] = [];
      for (const raw of feeds[feed]!.feed.items) {
        const key = urlKey(raw.link);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        // 読めない日時と、先の日時は、日時が無いものとして扱う（page-model.ts の knownDate）。
        const date = knownDate(raw.date, now);
        const item = date === raw.date ? raw : withoutDate(raw);
        if (date) dated.push({ feed, item, key, time: Date.parse(date) });
        else noDate.push({ feed, item, key });
      }
      undated.push(noDate);
    }

    // 2. 窓を切る。
    //    日時のある記事：新しい順に「新しい記事（FRESH_DAYS 日以内）の全部」。それが席の数より少なければ、
    //    古い記事を足して、席の数まで。新しい記事が1件も無いフィードにも、席を埋める記事が残る。
    dated.sort((a, b) => b.time! - a.time!);
    const fresh = dated.filter((c) => !isTooOld(c.item.date, now)).length;
    const window = dated.slice(0, Math.max(fresh, MAX_ITEMS_PER_SECTION));
    //    日時の無い記事：新しいかどうかが分からない。フィードに書いてある順の先頭から、席の数だけ。
    //    フィードが2つ以上なら、1件ずつ順に取る。
    window.push(...takeInTurn(undated, MAX_ITEMS_PER_SECTION));
    for (const candidate of window) windows[candidate.feed]!.push(candidate);

    // 3. 窓の中で、前の日までに見出しを書いた記事を抜く。残りが、AI に渡す候補。候補は2種類ある。
    //    - 見出しの無い記事。
    //    - 今日見出しを書いた記事。同じ日の作り直しで、順位とクイズを付け直すために、もう一度渡す。
    //    枠には、見出しの無い記事を先に入れる。今日の記事は、残った枠に、新しい順で入れる。
    //    逆にすると、朝に上限まで渡したセクションでは、そのあと出た記事も、朝に渡せなかった記事も、
    //    その日のうちは AI に渡らない。順位の無い記事は、順位のある朝の記事の下に並ぶので（page-model.ts）、紙面に出ない。
    const today: Candidate[] = [];
    const unwrittenByFeed = new Map<number, Candidate[]>();
    for (const candidate of window) {
      const known = rememberedHeadline(input.headlines, feeds[candidate.feed]!.url, candidate.key);
      candidate.headlined = Boolean(known);
      if (headlinedBefore(known, now)) continue;
      if (known) today.push(candidate);
      else unwrittenByFeed.set(candidate.feed, [...(unwrittenByFeed.get(candidate.feed) ?? []), candidate]);
    }
    // 見出しの無い記事は、フィードから1件ずつ順に取る。紙面は、まだ載せていない記事のあるフィードごとに
    // 1席を先に取る（page-model.ts）。その席に来る記事に、見出しが無いままにならないように。
    const unwritten = takeInTurn([...unwrittenByFeed.values()], MAX_GIVEN_PER_SECTION);
    queues.push({ unwritten, today: today.slice(0, MAX_GIVEN_PER_SECTION - unwritten.length) });
  }

  // 4. 全部を合わせた上限。セクションから1件ずつ順に取る。記事の多いセクションが、ほかの分まで取らないように。
  //    ここでも、見出しの無い記事が先。全部のセクションの分を取り終えてから、今日の記事を取る。
  const given = new Set<Candidate>();
  let left = input.maxGiven ?? MAX_FEED_ARTICLES;
  for (const phase of ['unwritten', 'today'] as const) {
    for (let round = 0; left > 0; round++) {
      let took = false;
      for (const queue of queues) {
        const candidate = queue[phase][round];
        if (!candidate || left <= 0) continue;
        given.add(candidate);
        left -= 1;
        took = true;
      }
      if (!took) break;
    }
  }

  // 渡さなかった記事を、見出しを覚えているか（remembered）、まだ無いか（waiting）で数える。
  const kept = windows.flat().filter((candidate) => !given.has(candidate));
  const remembered = kept.filter((candidate) => candidate.headlined).length;
  return {
    feeds: feeds.map((feed, i) => ({
      url: feed.url,
      finalUrl: feed.finalUrl,
      title: feed.feed.title,
      ...(feed.feed.site ? { site: feed.feed.site } : {}),
      window: windows[i]!.map((candidate) => candidate.item),
      given: windows[i]!.filter((candidate) => given.has(candidate)).map((candidate) => candidate.item),
    })),
    counts: { window: given.size + kept.length, given: given.size, remembered, waiting: kept.length - remembered },
  };
}

/** 紙面を組み立てるときの、記事の事実（URL、日時、絵、元の題）。 */
export function catalogOf(items: FeedItem[]): CatalogItem[] {
  return items.map((item) => ({
    url: item.link,
    ...(item.date ? { date: item.date } : {}),
    ...(item.image ? { image: item.image, ...(item.person ? { person: true } : {}) } : {}),
    title: item.title,
  }));
}

/** HTML の字と、属性の値に入れてよい形にする。 */
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * エージェントに渡す HTML。今回渡す記事（given）だけを書く。記事1つが <article> 1つ。題のリンク、<time datetime>、ひとこと。
 * 投稿と同じ部品（article と time）を使う。どれが新しいかは、号外が日時で決める（page-model.ts）。
 * 字は全部、こちらで書き直してから入れる。フィードに書いてあったタグは、1つも通さない。絵の URL は書かない。
 *
 * 渡すのがフィードの一部であることを、HTML に書く。記事の少ないファイルを、読めなかったと取り違えないように。
 */
export function feedToHtml(feed: PlannedFeed): string {
  const count = feed.given.length;
  const lines = [
    `<h1>${esc(feed.title)}</h1>`,
    `<p>フィード（RSS か Atom）。号外が ${esc(feed.finalUrl)} から直接読んだ。記事1つが article 1つで、新しい順。</p>`,
  ];
  if (feed.site) lines.push(`<p>サイト：<a href="${esc(feed.site)}">${esc(feed.site)}</a></p>`);
  lines.push(
    `<p>ここにあるのは、号外がまだ見出しを書いていない記事（${count}件）。フィードの全部ではない。この${count}件の全部に、見出しを書く。</p>`,
  );
  for (const item of feed.given) {
    lines.push('<article>', `<h2><a href="${esc(item.link)}">${esc(item.title)}</a></h2>`);
    if (item.date) lines.push(`<time datetime="${esc(item.date)}">${esc(item.date)}</time>`);
    if (item.author) lines.push(`<p>書いた人：${esc(item.author)}</p>`);
    if (item.summary) lines.push(`<p>${esc(item.summary)}</p>`);
    lines.push('</article>');
  }
  return lines.join('\n');
}
