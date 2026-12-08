import type { PageSource } from './page-model';
import { canonicalUrl } from './pinned';

/**
 * 必ず読むページについて、前に作ったときに分かったこと。設定の札に、名前と読み方を出すために覚えておく。
 *
 * 分かるのは、1度読んだあと。URL の字だけでは、フィードかどうかも、サイトの名前も分からない。
 * 読んだページの記録（buildMemo）は、作り終わると消す。だから、札に出す分だけを、ここに抜き出して残す。
 *
 * ここは計算だけ。chrome も node:* も読み込まないので、Chrome の外で試せる。
 */
export interface PinnedPageInfo {
  /** サイトの名前。紙面のセクションの見出しと同じ決め方（AI が付けた名前、無ければフィードの題名、無ければホスト名）。 */
  name: string;
  /** 読み方。feed は、窓を開かずに読んだ。page は、窓を前に出して読んだ。 */
  kind: 'feed' | 'page';
}

/** 鍵は、比べるための形にそろえた URL（canonicalUrl）。 */
export type PinnedInfo = Record<string, PinnedPageInfo>;

/** 名前の長さの上限。札の1行に収まるくらい。 */
const MAX_INFO_NAME = 60;

/** 保存してあったもの。形が崩れている所は、無いものとして扱う。 */
export function readPinnedInfo(saved: unknown): PinnedInfo {
  const info: PinnedInfo = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return info;
  for (const [url, value] of Object.entries(saved)) {
    const { name, kind } = (value ?? {}) as Partial<PinnedPageInfo>;
    if (typeof name === 'string' && name && (kind === 'feed' || kind === 'page')) info[url] = { name, kind };
  }
  return info;
}

/** その URL について、分かっていること。まだ読んでいなければ undefined。 */
export function pinnedInfoFor(info: PinnedInfo, url: string): PinnedPageInfo | undefined {
  const key = canonicalUrl(url);
  // 自分で持っている鍵だけを見る。「constructor」のような、初めからある名前を拾わない。
  return Object.hasOwn(info, key) ? info[key] : undefined;
}

/**
 * 前に作ったときの、サイトの名前。サイト（www. を取ったホスト名）で引ける形にする。
 * 紙面の見出しの名前を決めるときに、今日 AI が名前を書かなかったサイトに使う（page-model.ts の siteNamer）。
 */
export function rememberedNames(info: PinnedInfo, sources: PageSource[]): Record<string, string> {
  const names: Record<string, string> = {};
  for (const source of sources) {
    const name = pinnedInfoFor(info, source.url)?.name;
    if (name && !Object.hasOwn(names, source.site)) names[source.site] = name;
  }
  return names;
}

/**
 * 作り終わったときに、覚え直す。
 *
 * - 今回読めたページは、今回の結果で上書きする。
 * - 今回読めなかったページは、前に分かったことを残す（1度の失敗で、札の名前が消えないように）。
 * - もう貼っていないページのことは、忘れる。
 */
export function rememberPinnedInfo(
  saved: unknown,
  pinned: string[],
  sources: PageSource[],
  nameOf: (site: string) => string,
): PinnedInfo {
  const before = readPinnedInfo(saved);
  const read = new Map<string, PageSource>();
  for (const source of sources) {
    const key = canonicalUrl(source.url);
    if (!read.has(key)) read.set(key, source);
  }

  const next: PinnedInfo = {};
  for (const url of pinned) {
    const key = canonicalUrl(url);
    const source = read.get(key);
    const known = source
      ? { name: clip(nameOf(source.site)) || source.site, kind: source.kind === 'feed' ? ('feed' as const) : ('page' as const) }
      : pinnedInfoFor(before, url);
    if (known?.name) next[key] = known;
  }
  return next;
}

const clip = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, MAX_INFO_NAME);
