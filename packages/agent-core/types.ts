/**
 * エージェントを動かす側が、どこであっても共有する約束ごと。
 *
 * この箱は、自分がどこで動いているかを知らない。
 * 拡張機能は chrome.history から、試すための道具はにせのデータから、同じ形のものを渡す。
 * この箱の中では、chrome も browser も node:* も読み込まない。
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

/** 削る前の、1サイト分の履歴。 */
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
