/**
 * Chrome の外で agent-core を試すための、にせのデータ。
 * 本物は拡張機能が用意する（chrome.history）。
 *
 * これは試すための道具で、本番の代わりではない。
 */
import type { RawSiteMetadata } from '@gogai/agent-core';

/** 拡張機能の lib/history.ts が chrome.history から作るものの、代役。 */
export function fixtureHistory(now = Date.now()): RawSiteMetadata[] {
  const make = (
    domain: string,
    totalVisits: number,
    uniquePages: number,
    hoursAgo: number,
    titles: string[],
    score: number,
  ): RawSiteMetadata => ({
    domain,
    totalVisits,
    uniquePages,
    lastVisitTime: now - hoursAgo * 60 * 60 * 1000,
    averageVisitsPerDay: totalVisits / 14,
    titles,
    urls: titles.map((_, i) => `https://${domain}/item/${i}`),
    relevanceScore: score,
  });

  return [
    make('news.ycombinator.com', 142, 63, 1, ['Hacker News', 'Show HN: a thing', 'Ask HN: how do you'], 0.94),
    make('lobste.rs', 58, 24, 3, ['Lobsters', 'Rust in the kernel'], 0.81),
    make('arstechnica.com', 44, 31, 6, ['Ars Technica', 'Space policy roundup'], 0.72),
    make('github.com', 210, 96, 0.5, ['GitHub', 'pull requests', 'issues'], 0.69),
    make('mail.google.com', 300, 4, 0.2, ['Inbox (12)'], 0.66),
    make('stackoverflow.com', 33, 30, 26, ['How to center a div'], 0.41),
    make('en.wikipedia.org', 21, 19, 50, ['Cache coherence', 'Byzantine fault'], 0.33),
    // 上位だけ残す場面を作るための、数合わせ。
    ...Array.from({ length: 40 }, (_, i) =>
      make(`filler-${i}.example.com`, 3, 2, 100 + i, [`Filler ${i}`], 0.2 - i * 0.001),
    ),
  ];
}
