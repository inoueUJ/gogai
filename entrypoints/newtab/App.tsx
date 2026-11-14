import { useCallback, useEffect, useState } from 'react';

import { getHistorySites, type RawSiteMetadata } from '@/lib/history';
import { loadSettings, saveSetting } from '@/lib/storage';

import { ApiKeySetup } from './components/ApiKeySetup';

/** 足場：何日分を見るか。タリさんは既定値を schemas.ts に置いている（ステップ5）。 */
const DAYS_TO_ANALYZE = 14;
const MAX_RESULTS = 30;

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [sites, setSites] = useState<RawSiteMetadata[]>([]);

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
    getHistorySites(DAYS_TO_ANALYZE, MAX_RESULTS).then(({ sites }) => setSites(sites));
  }, []);

  const saveKey = useCallback(async (key: string) => {
    await saveSetting('apiKey', key);
    setApiKey(key);
  }, []);

  if (loading) return null;
  if (!apiKey) return <ApiKeySetup onSave={saveKey} />;

  return (
    <main>
      <h1>号外</h1>
      <p>{today}</p>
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
