import type { RawSiteMetadata } from "./history";

/**
 * 足場：packages/agent-core/types.ts に、
 * 既定値を schemas.ts に、このファイルを packages/agent-core/ に置いている。
 * ステップ4と5で引っ越す。
 */

/** 1サイト分の履歴を、Claude に送れる大きさまで削ったもの。 */
export interface SiteDigest {
  domain: string;
  visits: number;
  pages: number;
  /** 日付の文字列。モデルは、機械向けの数字より日付の方が考えやすい。 */
  lastVisit: string;
  score: number;
  /** 上限つき。urls は全部捨てる。 */
  sampleTitles: string[];
}

export interface GetHistoryResult {
  windowDays: number;
  /** モデルに見えていない分の大きさ。これが無いと、モデルは渡されたものを全部だと思い込む。 */
  totalSitesSeen: number;
  sites: SiteDigest[];
}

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
