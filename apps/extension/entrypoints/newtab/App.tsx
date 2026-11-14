import Anthropic from '@anthropic-ai/sdk';
import { useCallback, useEffect, useState } from 'react';

import {
  buildHistoryDigest,
  type GetHistoryResult,
  type RawSiteMetadata,
} from '@gogai/agent-core';

import { getHistorySites } from '@/lib/history';
import { loadSettings, saveSetting } from '@/lib/storage';

import { ApiKeySetup } from './components/ApiKeySetup';
import { btn } from './components/ui';

/** 足場：何日分を見るか。タリさんは既定値を schemas.ts に置いている（ステップ5）。 */
const DAYS_TO_ANALYZE = 14;
const MAX_RESULTS = 30;

/**
 * 足場：Claude に1回だけ質問する。ステップ5でエージェントに置き換えるときに消す。
 */
async function askClaude(apiKey: string, digest: GetHistoryResult) {
  // dangerouslyAllowBrowser：SDK は、ブラウザで動くとキーが他人に見える事故を心配して止める。
  // gogai では、キーの持ち主とページを開く人が同じなので、その事故は起きない。
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

  const response = await client.messages.create({
    model: 'claude-sonnet-5-5',
    max_tokens: 16000,
    messages: [
      {
        role: 'user',
        content:
          '次の JSON は、ある人の閲覧履歴を、サイトごとにまとめて上位だけ残したものです。' +
          'totalSitesSeen は、削る前のサイトの数です。' +
          'この人が最近何に関心を持っているかを、日本語で3文以内で教えてください。\n\n' +
          JSON.stringify(digest),
      },
    ],
  });

  const text = response.content
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('');

  return {
    text: response.stop_reason === 'refusal' ? 'Claude がこの依頼を断った。' : text,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  };
}

type Answer = Awaited<ReturnType<typeof askClaude>>;

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [sites, setSites] = useState<RawSiteMetadata[]>([]);
  const [totalSitesSeen, setTotalSitesSeen] = useState(0);
  const [asking, setAsking] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const today = new Date().toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });

  // 保存してあるキーを読む。読み終わるまでは何も出さない。
  useEffect(() => {
    (async () => {
      try {
        const settings = await loadSettings();
        setApiKey(settings.apiKey);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    getHistorySites(DAYS_TO_ANALYZE, MAX_RESULTS).then(({ sites, totalSitesSeen }) => {
      setSites(sites);
      setTotalSitesSeen(totalSitesSeen);
    });
  }, []);

  const saveKey = useCallback(async (key: string) => {
    await saveSetting('apiKey', key);
    setApiKey(key);
  }, []);

  const ask = useCallback(async () => {
    if (!apiKey) return;
    setAsking(true);
    setError(null);
    try {
      // 送る前に縮める。画面の一覧は、縮める前のものをそのまま出している。
      const digest = buildHistoryDigest(sites, {
        daysToAnalyze: DAYS_TO_ANALYZE,
        maxResults: MAX_RESULTS,
        totalSitesSeen,
      });
      setAnswer(await askClaude(apiKey, digest));
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        setError('API キーが正しくない。');
      } else if (err instanceof Anthropic.RateLimitError) {
        setError('呼びすぎ。少し待ってからもう一度。');
      } else if (err instanceof Anthropic.APIError) {
        setError(`API エラー ${err.status}：${err.message}`);
      } else {
        setError(String(err));
      }
    } finally {
      setAsking(false);
    }
  }, [apiKey, sites, totalSitesSeen]);

  if (loading) return null;
  if (!apiKey) return <ApiKeySetup onSave={saveKey} />;

  return (
    <main>
      <h1>号外</h1>
      <p>{today}</p>
      <button style={{ ...btn, opacity: asking ? 0.5 : 1 }} disabled={asking} onClick={ask}>
        {asking ? '考え中…' : 'Claude に聞く'}
      </button>
      {error && <p style={{ color: '#a02620' }}>{error}</p>}
      {answer && (
        <section>
          <p>{answer.text}</p>
          <small>
            送った量 {answer.inputTokens} トークン／返ってきた量 {answer.outputTokens} トークン
          </small>
        </section>
      )}
      <ol>
        {sites.map((site) => (
          <li key={site.domain}>
            <strong>{site.domain}</strong>　点数 {site.relevanceScore.toFixed(3)}／
            {site.totalVisits}回／{site.uniquePages}ページ
            <br />
            <small>{site.titles.slice(0, 3).join(' ・ ')}</small>
          </li>
        ))}
      </ol>
    </main>
  );
}

export default App;
