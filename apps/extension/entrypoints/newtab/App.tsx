import Anthropic from '@anthropic-ai/sdk';
import { useCallback, useEffect, useState } from 'react';

import { runHomepageBuild, type RunPhase } from '@gogai/agent-core';

import { browserBridge } from '@/lib/browser-bridge';
import { extensionStore, loadSettings, saveSetting } from '@/lib/storage';

import { ApiKeySetup } from './components/ApiKeySetup';
import { btn } from './components/ui';

/** 画面に残す記録の行数。 */
const LOG_RETENTION = 40;

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<RunPhase | null>(null);
  const [detail, setDetail] = useState('');
  const [narration, setNarration] = useState('');
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** エージェントが書いたページのコード。表示するのはステップ7。いまは文字のまま出す。 */
  const [code, setCode] = useState<string | null>(null);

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

  const saveKey = useCallback(async (key: string) => {
    await saveSetting('apiKey', key);
    setApiKey(key);
  }, []);

  /**
   * 足場：エージェントを、この新しいタブのページの中で動かしている。
   * 作っている間にタブを閉じると止まり、後片付けも走らない。
   * ステップ8で、裏で動く service worker に移す。
   */
  const build = useCallback(async () => {
    if (!apiKey) return;
    setRunning(true);
    setPhase('setup');
    setDetail('');
    setNarration('');
    setLogs([]);
    setError(null);
    setCode(null);

    try {
      // dangerouslyAllowBrowser：SDK は、ブラウザで動くとキーが他人に見える事故を心配して止める。
      // gogai では、キーの持ち主とページを開く人が同じなので、その事故は起きない。
      const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });

      const result = await runHomepageBuild({
        client,
        bridge: browserBridge,
        store: extensionStore,
        callbacks: {
          onPhase: (p, d) => {
            setPhase(p);
            setDetail(d ?? '');
          },
          onText: (text) => setNarration((n) => n + text),
          onLog: (line) => setLogs((l) => [...l.slice(-LOG_RETENTION), line]),
        },
      });
      setCode(result.code);
    } catch (err) {
      setPhase('error');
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
      setRunning(false);
    }
  }, [apiKey]);

  if (loading) return null;
  if (!apiKey) return <ApiKeySetup onSave={saveKey} />;

  return (
    <main style={{ maxWidth: 860, margin: '0 auto', padding: 24, textAlign: 'left' }}>
      <h1>号外</h1>
      <p>{today}</p>

      <button style={{ ...btn, opacity: running ? 0.5 : 1 }} disabled={running} onClick={build}>
        {running ? '作っている…' : '今日のページを作る'}
      </button>
      {running && <p>作っている間は、このタブを閉じないこと。</p>}

      {phase && (
        <p>
          <strong>段階：{phase}</strong> {detail}
        </p>
      )}
      {error && <p style={{ color: '#a02620' }}>{error}</p>}
      {narration && <p style={{ whiteSpace: 'pre-wrap' }}>{narration}</p>}

      {logs.length > 0 && (
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, opacity: 0.75 }}>{logs.join('\n')}</pre>
      )}

      {code && (
        <section>
          <h2>できたページのコード（{code.length} 文字）</h2>
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 480, overflow: 'auto' }}>
            {code}
          </pre>
        </section>
      )}
    </main>
  );
}

export default App;
