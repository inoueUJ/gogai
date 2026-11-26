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
