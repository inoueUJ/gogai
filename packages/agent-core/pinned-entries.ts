import { canonicalUrl, type PinnedGroup } from './pinned';

/**
 * 設定の「必ず読むページ」の一覧を、画面で触るときの形。上から順に、札（URL 1つ）か、枠（名前と、中の札）。
 *
 * 保存する形は、これとは別。URL の並び（pinnedUrls）と、枠（pinnedGroups）の2つに分けて保存する。
 * URL の並びは、枠を知らない所（行の読み方、AI への頼みごと、フィードを先に読む所）が、今までどおり読める。
 * 枠の保存が消えても、URL は残る。toPinnedEntries と fromPinnedEntries が、2つの形を行き来する。
 *
 * ここは計算だけ。chrome も node:* も読み込まないので、Chrome の外で試せる。どの関数も、渡された一覧を変えない。
 */
export type PinnedEntry =
  | { kind: 'url'; url: string }
  /** id は、画面が枠を見分けるための印。保存しない（名前は、書き換えられるし、重なってもよいので、印にならない）。 */
  | { kind: 'group'; id: string; name: string; urls: string[] };

/**
 * 一覧の中の場所。group が無ければ、一番外側の index 番目。
 * group があれば、外側の group 番目にある枠の中の、index 番目。
 */
export interface PinnedSpot {
  group?: number;
  index: number;
}

/** 新しく作った枠の、初めの名前。名前を消して保存したときも、これになる。 */
export const DEFAULT_GROUP_NAME = '新しい枠';

type Group = Extract<PinnedEntry, { kind: 'group' }>;

/** 保存してある形から、画面で触る形を作る。枠は、中の最初の URL がある場所に置く。 */
export function toPinnedEntries(urls: string[], groups: PinnedGroup[]): PinnedEntry[] {
  // 同じ URL が2つの枠に入っていたら、先の枠のものとする。
  const groupOf = new Map<string, number>();
  groups.forEach((group, gi) => {
    for (const url of group.urls) {
      const key = canonicalUrl(url);
      if (!groupOf.has(key)) groupOf.set(key, gi);
    }
  });

  const entries: PinnedEntry[] = [];
  const made = new Map<number, Group>();
  for (const url of urls) {
    const gi = groupOf.get(canonicalUrl(url));
    if (gi === undefined) {
      entries.push({ kind: 'url', url });
      continue;
    }
    let entry = made.get(gi);
    if (!entry) {
      entry = { kind: 'group', id: `g${gi}`, name: groups[gi]!.name, urls: [] };
      made.set(gi, entry);
      entries.push(entry);
    }
    entry.urls.push(url);
  }
  return entries;
}

/** 画面で触る形から、保存する形を作る。空の枠は捨てる。 */
export function fromPinnedEntries(entries: PinnedEntry[]): { urls: string[]; groups: PinnedGroup[] } {
  const urls: string[] = [];
  const groups: PinnedGroup[] = [];
  for (const entry of entries) {
    if (entry.kind === 'url') {
      urls.push(entry.url);
    } else if (entry.urls.length) {
      urls.push(...entry.urls);
      groups.push({ name: entry.name.trim() || DEFAULT_GROUP_NAME, urls: [...entry.urls] });
    }
  }
  return { urls, groups };
}

/** 一覧の一番下に、札を足す。 */
export function appendPinnedUrls(entries: PinnedEntry[], urls: string[]): PinnedEntry[] {
  return [...entries, ...urls.map((url): PinnedEntry => ({ kind: 'url', url }))];
}

/** 一覧の一番下に、空の枠を足す。足した枠の id も返す（画面が、名前の欄にキーを合わせるため）。 */
export function addPinnedGroup(entries: PinnedEntry[]): { entries: PinnedEntry[]; id: string } {
  const taken = new Set(entries.flatMap((entry) => (entry.kind === 'group' ? [entry.id] : [])));
  let n = taken.size;
  while (taken.has(`g${n}`)) n += 1;
  const id = `g${n}`;
  return { entries: [...entries, { kind: 'group', id, name: DEFAULT_GROUP_NAME, urls: [] }], id };
}

/** 外側の index 番目にある枠の名前を変える。 */
export function renamePinnedGroup(entries: PinnedEntry[], index: number, name: string): PinnedEntry[] {
  return entries.map((entry, i) => (i === index && entry.kind === 'group' ? { ...entry, name } : entry));
}

/** 外側の index 番目にある枠をほどく。中の札は消さず、枠があった場所に、順番のまま並べる。 */
export function ungroupPinnedEntry(entries: PinnedEntry[], index: number): PinnedEntry[] {
  return entries.flatMap((entry, i): PinnedEntry[] =>
    i === index && entry.kind === 'group' ? entry.urls.map((url) => ({ kind: 'url', url })) : [entry],
  );
}

/** 札を1つ消す。外側の場所が枠なら、何もしない（枠は、ほどいて消す）。 */
export function removePinnedUrl(entries: PinnedEntry[], at: PinnedSpot): PinnedEntry[] {
  if (at.group === undefined) return entries.filter((entry, i) => !(i === at.index && entry.kind === 'url'));
  return entries.map((entry, i) =>
    i === at.group && entry.kind === 'group' ? { ...entry, urls: entry.urls.filter((_, j) => j !== at.index) } : entry,
  );
}

/** その場所にあるもの。枠の中の札は、札の形にして返す。無ければ undefined。 */
function entryAt(entries: PinnedEntry[], at: PinnedSpot): PinnedEntry | undefined {
  if (at.group === undefined) return entries[at.index];
  const group = entries[at.group];
  const url = group?.kind === 'group' ? group.urls[at.index] : undefined;
  return url === undefined ? undefined : { kind: 'url', url };
}

/**
 * from にあるものを、to のすき間に動かす。
 *
 * to は、動かす前の一覧で数えた「すき間」。index 番目のものの前に入る。並びの長さと同じなら、一番後ろ。
 * 札は、外側にも、枠の中にも動かせる。枠は、外側にしか動かせない（枠の中に枠は作らない）。
 * 場所がおかしければ、渡された一覧をそのまま返す。
 */
export function movePinnedEntry(entries: PinnedEntry[], from: PinnedSpot, to: PinnedSpot): PinnedEntry[] {
  const moved = entryAt(entries, from);
  if (!moved) return entries;
  const target = to.group === undefined ? undefined : entries[to.group];
  if (to.group !== undefined && (moved.kind === 'group' || target?.kind !== 'group')) return entries;
  const room = target?.kind === 'group' ? target.urls.length : entries.length;
  if (!Number.isInteger(to.index) || to.index < 0 || to.index > room) return entries;

  // 元の場所には、先に空の印（null）を置く。抜いてから差し込むと、後ろの番号が1つずれて、to が指す場所が変わるため。
  type Slot = { kind: 'url'; url: string } | { kind: 'group'; id: string; name: string; urls: Array<string | null> } | null;
  const top: Slot[] = entries.map((entry) => (entry.kind === 'group' ? { ...entry, urls: [...entry.urls] } : entry));
  const into = to.group === undefined ? undefined : top[to.group];

  const source = from.group === undefined ? undefined : top[from.group];
  if (source?.kind === 'group') source.urls[from.index] = null;
  else top[from.index] = null;

  if (into?.kind === 'group' && moved.kind === 'url') into.urls.splice(to.index, 0, moved.url);
  else top.splice(to.index, 0, moved.kind === 'group' ? { ...moved, urls: [...moved.urls] } : moved);

  return top.flatMap((slot): PinnedEntry[] => {
    if (!slot) return [];
    return slot.kind === 'group' ? [{ ...slot, urls: slot.urls.filter((url): url is string => url !== null) }] : [slot];
  });
}

/**
 * 矢印キーで、1つ上（-1）か、1つ下（+1）へ動かす。動かしたあとの一覧と、動いた先の場所を返す。動けなければ null。
 *
 * 見た目の順に、1歩ずつ進む。
 * - 札の隣が枠なら、枠をまたがず、枠の中に入る（下へなら一番上、上へなら一番下）。
 * - 枠の端にある札は、枠の外へ出る（上へなら枠の前、下へなら枠の後ろ）。
 * - 枠は、隣のもの（札でも枠でも）と、まるごと入れ替わる。
 */
export function stepPinnedEntry(
  entries: PinnedEntry[],
  from: PinnedSpot,
  direction: -1 | 1,
): { entries: PinnedEntry[]; at: PinnedSpot } | null {
  if (from.group !== undefined) {
    const group = entries[from.group];
    if (group?.kind !== 'group' || group.urls[from.index] === undefined) return null;
    const next = from.index + direction;
    if (next >= 0 && next < group.urls.length) {
      const to = { group: from.group, index: direction > 0 ? next + 1 : next };
      return { entries: movePinnedEntry(entries, from, to), at: { group: from.group, index: next } };
    }
    const index = direction > 0 ? from.group + 1 : from.group;
    return { entries: movePinnedEntry(entries, from, { index }), at: { index } };
  }

  const here = entries[from.index];
  const next = from.index + direction;
  const neighbor = entries[next];
  if (!here || !neighbor) return null;
  if (here.kind === 'url' && neighbor.kind === 'group') {
    const index = direction > 0 ? 0 : neighbor.urls.length;
    // 下へ入るときは、自分を抜いた分、枠が1つ上がる。
    const group = direction > 0 ? next - 1 : next;
    return { entries: movePinnedEntry(entries, from, { group: next, index }), at: { group, index } };
  }
  return { entries: movePinnedEntry(entries, from, { index: direction > 0 ? next + 1 : next }), at: { index: next } };
}
