import type { ScrapedPage } from '@gogai/agent-core';

/**
 * ページの読み分け。chrome.* を読み込まないので、Chrome の外（harness/read-pages.test.ts）で試せる。
 * 本物の読み方（RSS を取る、窓で開く）は、lib/browser-bridge.ts が渡す。
 *
 * 読み方は3つ。
 * - 使う人が「必ず読むページ」に貼ったフィード：窓を開かずに、直接読む。
 * - 使う人が貼った、フィードでないページ（SNS のリストなど）：窓を前に出して読む。
 *   裏に隠れた窓のページは、送っても中身を出さないことがある（docs/notes/14-pinned-pages.md）。
 *   その人が自分で欲しいと貼ったページなので、取れることを先にする。
 * - エージェントが選んだページ：裏の窓で読む。使っている人の邪魔をしない（タリさんと同じ）。
 */

type Report = { pages: ScrapedPage[]; failed: Array<{ url: string; reason: string }> };

export interface PageReaders {
  /** 必ず読むページを、RSS として読んでみる。RSS でなかったものは rest で返す。 */
  readFeeds(urls: string[]): Promise<Report & { rest: string[] }>;
  /** ブラウザで開いて読む。inFront なら、窓を前に出す。 */
  scrape(urls: string[], inFront: boolean): Promise<Report>;
}

const NOTHING = { pages: [], failed: [], rest: [] };

export async function readPages(urls: string[], pinned: string[], readers: PageReaders): Promise<Report> {
  const mine = new Set(pinned);
  const pinnedHere = urls.filter((url) => mine.has(url));
  const behind = urls.filter((url) => !mine.has(url));

  const feeds = pinnedHere.length ? await readers.readFeeds(pinnedHere) : NOTHING;

  // 前に出す窓を先に開き、閉じてから、裏の窓を開く。
  // 同時に開くと、窓の重なりの順が決まらない。前の窓を閉じたとき、キー入力が使っている窓ではなく、
  // 裏の窓に移る恐れがある（測ってはいない。順に開けば、その心配が無い）。
  const front = feeds.rest.length ? await readers.scrape(feeds.rest, true) : NOTHING;
  const back = behind.length ? await readers.scrape(behind, false) : NOTHING;

  // 頼まれた順に並べ直す。
  const byUrl = new Map<string, ScrapedPage>(
    [...feeds.pages, ...front.pages, ...back.pages].map((page) => [page.url, page]),
  );
  return {
    pages: urls.flatMap((url) => byUrl.get(url) ?? []),
    failed: [...feeds.failed, ...front.failed, ...back.failed],
  };
}
