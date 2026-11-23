import type { BrowserBridge } from '@gogai/agent-core';

import { getHistorySites } from './history';
import { readPages } from './read-pages';
import { readFeeds, scrapeUrls } from './scraper';

/**
 * 本物のブラウザにしかできないこと2つを、chrome.history と chrome.tabs でやる。
 * agent-core が決めた約束（BrowserBridge）に、本物をつなぐだけの場所。
 * ページの読み分け（フィード、前の窓、裏の窓）は lib/read-pages.ts にある。
 */
export const browserBridge: BrowserBridge = {
  getHistory: ({ daysToAnalyze, maxResults }) => getHistorySites(daysToAnalyze, maxResults),

  getPageHtml: ({ urls, loadDelayMs, pinned = [] }) =>
    readPages(urls, pinned, {
      readFeeds,
      scrape: (list, inFront) => scrapeUrls(list, { loadDelay: loadDelayMs, inFront }),
    }),
};
