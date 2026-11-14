import { describe, expect, test } from 'bun:test';

import { buildHistoryDigest, slugifyUrl } from '@gogai/agent-core';

import { fixtureHistory } from './node-bridge';

describe('buildHistoryDigest', () => {
  const sites = fixtureHistory();

  test('件数が maxResults で止まる', () => {
    const digest = buildHistoryDigest(sites, { daysToAnalyze: 14, maxResults: 5 });
    expect(digest.sites).toHaveLength(5);
  });

  test('モデルに見えていない分を伝える', () => {
    const digest = buildHistoryDigest(sites, { daysToAnalyze: 14, maxResults: 5 });
    expect(digest.totalSitesSeen).toBe(sites.length);
    expect(digest.totalSitesSeen).toBeGreaterThan(digest.sites.length);
  });

  test('点数の高い順に並ぶ', () => {
    const digest = buildHistoryDigest(sites, { daysToAnalyze: 14, maxResults: 10 });
    const scores = digest.sites.map((s) => s.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(digest.sites[0].domain).toBe('news.ycombinator.com');
  });

  test('urls を全部捨て、タイトルは上限まで', () => {
    const fat = [
      {
        domain: 'example.com',
        totalVisits: 10,
        uniquePages: 9,
        lastVisitTime: Date.now(),
        averageVisitsPerDay: 1,
        titles: Array.from({ length: 50 }, (_, i) => `title ${i}`),
        urls: Array.from({ length: 50 }, (_, i) => `https://example.com/${i}`),
        relevanceScore: 0.5,
      },
    ];
    const digest = buildHistoryDigest(fat, { daysToAnalyze: 14, maxResults: 10 });
    expect(digest.sites[0].sampleTitles).toHaveLength(5);
    expect(JSON.stringify(digest)).not.toContain('example.com/0');
  });

  test('時刻は日付の文字列で、機械向けの数字ではない', () => {
    const digest = buildHistoryDigest(sites, { daysToAnalyze: 14, maxResults: 3 });
    for (const site of digest.sites) {
      expect(site.lastVisit).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
  });

  test('1回で送れる大きさに収まる', () => {
    const digest = buildHistoryDigest(sites, { daysToAnalyze: 14, maxResults: 30 });
    // 4文字でおよそ1トークン。数千トークンであって、数百万ではない。
    expect(JSON.stringify(digest).length).toBeLessThan(40_000);
  });
});

describe('slugifyUrl', () => {
  test('www と、英数字でない文字を取り除く', () => {
    expect(slugifyUrl('https://www.news.ycombinator.com/news')).toBe('news_ycombinator_com');
  });

  test('URL として読めなくても落ちない', () => {
    expect(slugifyUrl('not a url')).toBe('not_a_url');
  });

  test('空の名前は返さない', () => {
    expect(slugifyUrl('///')).toBe('page');
  });
});
