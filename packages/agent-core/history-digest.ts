import type { GetHistoryResult, RawSiteMetadata, SiteDigest } from './types';

/** 足場：タリさんはこの数字を schemas.ts に置いている。ステップ5で引っ越す。 */
/** 1サイトにつき、タイトルを何本まで残すか。 */
const SAMPLE_TITLES = 5;

/**
 * 生の履歴を、1回で送れる大きさに縮める。
 *
 * 生の履歴は、数千のサイトと、上限のないタイトルや URL を持つことがある。
 * そのまま送ると高く、遅く、上限を超える。だから送る前にここで、
 * 並べ、上位だけ残し、URL を捨てる。
 */
export function buildHistoryDigest(
  sites: RawSiteMetadata[],
  opts: { daysToAnalyze: number; maxResults: number; totalSitesSeen?: number },
): GetHistoryResult {
  const ranked = [...sites].sort((a, b) => b.relevanceScore - a.relevanceScore);
  const capped = ranked.slice(0, opts.maxResults);

  const digest: SiteDigest[] = capped.map((site) => ({
    domain: site.domain,
    visits: site.totalVisits,
    pages: site.uniquePages,
    lastVisit: new Date(site.lastVisitTime).toISOString(),
    score: Number(site.relevanceScore.toFixed(3)),
    sampleTitles: site.titles.slice(0, SAMPLE_TITLES),
  }));

  return {
    windowDays: opts.daysToAnalyze,
    // 何を削ったかを伝える。3400サイトのうち30件だけ渡して黙っていると、
    // モデルは全部を見たつもりで考える。
    totalSitesSeen: opts.totalSitesSeen ?? sites.length,
    sites: digest,
  };
}
