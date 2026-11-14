import type { BrowserBridge } from '@gogai/agent-core';

import { getHistorySites } from './history';
import { scrapeUrls } from './scraper';

/**
 * 本物のブラウザにしかできないこと2つを、chrome.history と chrome.tabs でやる。
 * agent-core が決めた約束（BrowserBridge）に、本物をつなぐだけの場所。
 */
export const browserBridge: BrowserBridge = {
  getHistory: ({ daysToAnalyze, maxResults }) => getHistorySites(daysToAnalyze, maxResults),
  getPageHtml: ({ urls, loadDelayMs }) => scrapeUrls(urls, { loadDelay: loadDelayMs }),
};
