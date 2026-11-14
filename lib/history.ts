/**
 * 1つのサイト（ドメイン）分の履歴。
 * 足場：タリさんはこの型を packages/agent-core/types.ts に置いている。
 * gogai にはまだ無いので、ステップ4でそこへ引っ越す。
 */
export interface RawSiteMetadata {
  domain: string;
  totalVisits: number;
  uniquePages: number;
  lastVisitTime: number;
  averageVisitsPerDay: number;
  titles: string[];
  urls: string[];
  relevanceScore: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** これより少ない回数しか見ていないサイトは、関心ではなく雑音として捨てる。 */
const MIN_VISITS = 2;

/**
 * 履歴を読み、サイトごとにまとめ、点数の高い順に並べて返す。
 */
export async function getHistorySites(
  daysToAnalyze: number,
  _maxResults: number,
): Promise<{ sites: RawSiteMetadata[]; totalSitesSeen: number }> {
  const items = await browser.history.search({
    text: '',
    startTime: Date.now() - daysToAnalyze * DAY_MS,
    maxResults: 10_000,
  });

  const ranked = rank(groupByDomain(items, daysToAnalyze), daysToAnalyze);
  return {
    sites: ranked,
    totalSitesSeen: ranked.length,
  };
}

function groupByDomain(
  items: { url?: string; title?: string; lastVisitTime?: number; visitCount?: number }[],
  days: number,
): RawSiteMetadata[] {
  const byDomain = new Map<string, RawSiteMetadata>();

  for (const item of items) {
    if (!item.url) continue;
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue; // chrome:// や file:// は捨てる

    const domain = url.hostname.replace(/^www\./, '');
    let site = byDomain.get(domain);
    if (!site) {
      site = {
        domain,
        totalVisits: 0,
        uniquePages: 0,
        lastVisitTime: 0,
        averageVisitsPerDay: 0,
        titles: [],
        urls: [],
        relevanceScore: 0,
      };
      byDomain.set(domain, site);
    }

    site.totalVisits += item.visitCount || 1;
    if (!site.urls.includes(item.url)) {
      site.urls.push(item.url);
      site.uniquePages++;
      if (item.title && !site.titles.includes(item.title)) site.titles.push(item.title);
    }
    if (item.lastVisitTime && item.lastVisitTime > site.lastVisitTime) {
      site.lastVisitTime = item.lastVisitTime;
    }
  }

  for (const site of byDomain.values()) site.averageVisitsPerDay = site.totalVisits / days;
  return [...byDomain.values()];
}

/**
 * 点数 = よく見るか（40%）+ 最近見たか（30%）+ いろいろなページを見ているか（20%）
 * + 毎日のように見ているか（10%）。それぞれ 0〜1 にそろえてから足す。
 */
function rank(sites: RawSiteMetadata[], days: number): RawSiteMetadata[] {
  const now = Date.now();
  for (const site of sites) {
    const daysSinceLastVisit = (now - site.lastVisitTime) / DAY_MS;
    site.relevanceScore =
      Math.min(site.totalVisits / 50, 1) * 0.4 +
      Math.max(0, 1 - daysSinceLastVisit / days) * 0.3 +
      Math.min(site.uniquePages / 10, 1) * 0.2 +
      Math.min(site.averageVisitsPerDay / 5, 1) * 0.1;
  }
  return sites
    .filter((s) => s.totalVisits >= MIN_VISITS)
    .sort((a, b) => b.relevanceScore - a.relevanceScore);
}
