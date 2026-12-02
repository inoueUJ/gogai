import { isAllowedUrl, isBlocked } from './site-filter';

/**
 * 「必ず読むページ」。設定に、1行に1つ URL を書く。
 *
 * 誰を読むかは、履歴からは出てこない。履歴のまとめはサイト単位で、SNS は1つのサイトにしか見えない。
 * だから、読みたいページ（SNS のリスト、ブログのフィード、通知のページなど）は、人が URL で渡す。
 *
 * ここは、書かれた行を読むだけ。chrome も node:* も読み込まないので、Chrome の外で試せる。
 */

/**
 * 書ける行の数。フィードもページも合わせて。
 * フィードは、号外が AI より先に読むので、AI が開くページ（MAX_PAGES_PER_CALL）には数えない。
 * フィードでないページ（SNS のリストなど）は、AI が開くページに数え、残りを履歴から選ぶ。
 */
export const MAX_PINNED_URLS = 16;

/**
 * 枠。使う人が、必ず読むページのいくつかを、名前を付けてまとめたもの。紙面で1つのセクションになる。
 * まとめるのは URL の単位。記事の話題では分けない。
 */
export interface PinnedGroup {
  name: string;
  /** 枠に入れたページ。必ず読むページ（pinnedUrls）に入っているもの。 */
  urls: string[];
}

export interface PinnedUrls {
  /** 読むページ。書かれた順。 */
  urls: string[];
  /** 読まない行と、その理由。画面に出すので、人が読む文にする。 */
  rejected: Array<{ line: string; reason: string }>;
}

/** 同じページかどうかを比べるための形。末尾の / と、# より後ろは無視する。 */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    return parsed.href.replace(/\/$/, '');
  } catch {
    return url;
  }
}

/**
 * 書かれた行から、読むページを決める。
 * 空の行と # で始まる行は飛ばす。「読まないサイト」に入っているものは、ここでも読まない（一覧が勝つ）。
 */
export function parsePinnedUrls(lines: string[], blockedSites: string[]): PinnedUrls {
  const urls: string[] = [];
  const rejected: PinnedUrls['rejected'] = [];
  const seen = new Set<string>();

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;

    // https:// を書き忘れた行（example.com/lists/1）は、付けて読む。
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(line) ? line : `https://${line}`;
    let href: string;
    try {
      // 空白の入った行は、先に断る。URL の読み方は動く場所で違い、Chrome は「not a url」を
      // 断らずに読んでしまう（Bun は断る）。どこで動いても同じ答えになるように、ここで決める。
      if (/\s/.test(line)) throw new Error('has whitespace');
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('not http');
      href = parsed.href;
    } catch {
      rejected.push({ line, reason: 'URL の形ではない' });
      continue;
    }

    const key = canonicalUrl(href);
    if (seen.has(key)) continue; // 同じページを2回書いても、読むのは1回。
    if (isBlocked(href, [])) {
      // 一覧が空でも止まるのは、localhost と内側のネットワークだけ。
      rejected.push({ line, reason: 'localhost や家の中のネットワークは読まない' });
      continue;
    }
    if (!isAllowedUrl(href, blockedSites)) {
      rejected.push({ line, reason: '「読まないサイト」に入っている' });
      continue;
    }
    if (urls.length >= MAX_PINNED_URLS) {
      rejected.push({ line, reason: `${MAX_PINNED_URLS}個を超えた` });
      continue;
    }
    seen.add(key);
    urls.push(href);
  }

  return { urls, rejected };
}

/**
 * 設定の一覧（1つの URL が1行の札）に、貼られた行を足す。足したあとの一覧と、足せなかった行を返す。
 *
 * 行の確かめは parsePinnedUrls と同じ。もう入っているページと、上限を超えた分は、理由を付けて返す。
 * いまの一覧は、確かめ直さない。貼ったあとで「読まないサイト」に入れたページも、札として残す。
 * 読むかどうかは、作るときに parsePinnedUrls がもう一度決める。
 */
export function addPinnedUrls(current: string[], lines: string[], blockedSites: string[]): PinnedUrls {
  const parsed = parsePinnedUrls(lines, blockedSites);
  const urls = [...current];
  const rejected = [...parsed.rejected];
  const have = new Set(current.map(canonicalUrl));

  for (const url of parsed.urls) {
    if (have.has(canonicalUrl(url))) {
      rejected.push({ line: url, reason: 'もう入っている' });
    } else if (urls.length >= MAX_PINNED_URLS) {
      rejected.push({ line: url, reason: `${MAX_PINNED_URLS}個を超えた` });
    } else {
      have.add(canonicalUrl(url));
      urls.push(url);
    }
  }
  return { urls, rejected };
}

/**
 * 一覧の from 番目を、to 番目に動かす。ほかは、順番を保ったまま詰める。元の一覧は変えない。
 * 番号が一覧の外なら、何も動かさない。
 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const inside = (i: number) => Number.isInteger(i) && i >= 0 && i < next.length;
  if (!inside(from) || !inside(to) || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item as T);
  return next;
}
