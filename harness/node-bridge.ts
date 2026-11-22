/**
 * Chrome の外で agent-core を試すための、にせのデータ。
 * 本物は拡張機能が用意する（chrome.history）。
 *
 * これは試すための道具で、本番の代わりではない。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { BrowserBridge, KVStore, RawSiteMetadata, ScrapedPage } from '@gogai/agent-core';

import { fetchFeed } from '../apps/extension/lib/feed';

/** harness が覚えておくもの（エージェントと環境の ID）の置き場。このスクリプトの隣に作る。 */
export const STATE_PATH = join(import.meta.dir, '.agent-state.json');
/** できたページの置き場。 */
export const OUT_DIR = join(import.meta.dir, 'out');
export const OUT_PATH = join(OUT_DIR, 'homepage.tsx');

/** KVStore の、JSON ファイル版。拡張機能では chrome.storage.local がこの役をする。 */
export class FileKVStore implements KVStore {
  constructor(private readonly path: string) {}

  private read(): Record<string, unknown> {
    if (!existsSync(this.path)) return {};
    try {
      return JSON.parse(readFileSync(this.path, 'utf-8'));
    } catch {
      return {};
    }
  }

  async get<T>(key: string): Promise<T | undefined> {
    return this.read()[key] as T | undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    const data = this.read();
    data[key] = value;
    writeFileSync(this.path, JSON.stringify(data, null, 2));
  }

  async remove(key: string): Promise<void> {
    const data = this.read();
    delete data[key];
    writeFileSync(this.path, JSON.stringify(data, null, 2));
  }
}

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

const USER_AGENT = 'Mozilla/5.0 (homepage-agent-harness)';

/** 拡張機能の lib/scraper.ts がやる掃除の、おおざっぱな代役。 */
function cleanHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\n{3,}/g, '\n\n');
}

function titleOf(html: string, url: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? m[1].trim().slice(0, 200) : url;
}

/**
 * BrowserBridge の、にせもの版。本物は拡張機能が chrome.history と chrome.tabs で用意する。
 *
 * これは試すための道具で、本番の代わりではない。
 * ログインが要るページも、JavaScript で作られるページも見えない。
 * だから本番では、getPageHtml を自分のブラウザの中で動かす。
 */
export const nodeBridge: BrowserBridge = {
  async getHistory() {
    const sites = fixtureHistory();
    return { sites, totalSitesSeen: sites.length };
  },

  async getPageHtml({ urls, pinned = [] }) {
    const pages: ScrapedPage[] = [];
    const failed: Array<{ url: string; reason: string }> = [];
    const mine = new Set(pinned);

    await Promise.all(
      urls.map(async (url) => {
        // 必ず読むページは、拡張機能と同じく、まず RSS として読んでみる（apps/extension/lib/feed.ts）。
        if (mine.has(url)) {
          const feed = await fetchFeed(url, (u, init) =>
            fetch(u, { ...init, headers: { ...(init?.headers as Record<string, string>), 'user-agent': USER_AGENT } }),
          );
          if (feed.kind === 'feed') {
            pages.push({ url, finalUrl: feed.finalUrl, title: feed.title, html: feed.html, kind: 'feed' });
            return;
          }
          if (feed.kind === 'failed') {
            failed.push({ url, reason: feed.reason });
            return;
          }
        }
        try {
          const res = await fetch(url, {
            headers: { 'user-agent': USER_AGENT },
            signal: AbortSignal.timeout(20_000),
          });
          if (!res.ok) {
            failed.push({ url, reason: `HTTP ${res.status}` });
            return;
          }
          const raw = await res.text();
          pages.push({ url, title: titleOf(raw, url), html: cleanHtml(raw) });
        } catch (err) {
          failed.push({ url, reason: String(err) });
        }
      }),
    );

    return { pages, failed };
  },
};
