import type { BrowserBridge } from '@gogai/agent-core';

import { getHistorySites } from './history';
import { readPages } from './read-pages';
import { readFeeds, scrapeUrls } from './scraper';

/**
 * 本物のブラウザにしかできないことを、chrome.history と chrome.tabs と、裏側の通信でやる。
 * agent-core が決めた約束（BrowserBridge）に、本物をつなぐだけの場所。
 * フィードは裏側が直接読む（lib/scraper.ts の readFeeds）。ページの読み分け（前の窓、裏の窓）は lib/read-pages.ts にある。
 */
export const browserBridge: BrowserBridge = {
  getHistory: ({ daysToAnalyze, maxResults }) => getHistorySites(daysToAnalyze, maxResults),

  readFeeds,

  getPageHtml: ({ urls, loadDelayMs, pinned = [] }) =>
    readPages(urls, pinned, {
      scrape: (list, inFront) => scrapeUrls(list, { loadDelay: loadDelayMs, inFront }),
    }),
};
