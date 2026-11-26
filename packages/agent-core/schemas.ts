/**
 * 2つの独自の道具に渡す値の形。上限は、受け取る側だけでなく、ここにも書く。
 * モデルが、どこまで頼めるかを見られるように。説明の字は、モデルが読む。
 */

/**
 * SDK の `BetaManagedAgentsCustomToolInputSchema` と形が合うもの。
 * SDK は、書き換えられる `required` と、何でも入る添字を求める。
 */
export interface ToolInputSchema {
  type: "object";
  properties: Record<string, unknown>;
  required: string[];
  [k: string]: unknown;
}

export const GET_HISTORY_SCHEMA: ToolInputSchema = {
  type: "object",
  properties: {
    daysToAnalyze: {
      type: "integer",
      minimum: 1,
      maximum: 90,
      description: "何日分の履歴を見るか。決めなければ14。",
    },
    maxResults: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      description: "点数の高い順に、何サイトまで返すか。決めなければ30。",
    },
  },
  required: [],
};

/**
 * getPageHtml を1回呼んで開けるページの数。必ず読むページはそこで足すので、受け取る側でも守る。
 * フィードは数えない（号外が AI より先に読む）。タリさんは8。使う人が読みたいものを多く貼れるように、16にした。
 */
export const MAX_PAGES_PER_CALL = 16;

export const GET_PAGE_HTML_SCHEMA: ToolInputSchema = {
  type: "object",
  properties: {
    urls: {
      type: "array",
      minItems: 1,
      maxItems: MAX_PAGES_PER_CALL,
      items: { type: "string" },
      description:
        "本物のブラウザのタブで開く URL。ログインが要るページも、JavaScript で作られるページも読める。" +
        "データセンターから取るのではなく、使う人の、ログインしたブラウザで開く。",
    },
    loadDelayMs: {
      type: "integer",
      minimum: 0,
      maximum: 30000,
      description: "読み込みのあと、遅れて出る中身のために、さらに待つ長さ（ミリ秒）。決めなければ8000。",
    },
  },
  required: ["urls"],
};

export const DEFAULTS = {
  daysToAnalyze: 14,
  maxResults: 30,
  loadDelayMs: 8000,
  /** 1サイトごとに渡す、ページの題の例の数。 */
  sampleTitles: 5,
} as const;
