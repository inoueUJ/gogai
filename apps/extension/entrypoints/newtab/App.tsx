import { useCallback, useEffect, useState } from 'react';

import { loadHomepage, loadSettings, saveSetting } from '@/lib/storage';
import { toRenderable } from '@/lib/transpile';

import { ApiKeySetup } from './components/ApiKeySetup';
import { HomepagePreview } from './components/HomepagePreview';
import { btn } from './components/ui';
import { useHomepageBuild } from './useHomepageBuild';

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  /** 変換を済ませた、表示できる形のページ。Sandpack に渡す。 */
  const [renderedCode, setRenderedCode] = useState<string | null>(null);

  // 作る仕事は、裏の service worker がやる。このタブは、様子を聞いて写すだけ。
  const { state, build } = useHomepageBuild((code) => setRenderedCode(toRenderable(code)));

  // 保存してあるキーと、前に作ったページを読む。読み終わるまでは何も出さない。
  useEffect(() => {
    (async () => {
      try {
        const [settings, homepage] = await Promise.all([loadSettings(), loadHomepage()]);
        setApiKey(settings.apiKey);
        if (homepage?.code) setRenderedCode(toRenderable(homepage.code));
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const saveKey = useCallback(async (key: string) => {
    await saveSetting('apiKey', key);
    setApiKey(key);
  }, []);

  if (loading) return null;
  if (!apiKey) return <ApiKeySetup onSave={saveKey} />;

  // 作っている間は、進み具合がタブ全体を使う。
  // 足場：見た目は仮のもの。8b で、5つの段階の表示に置き換える。
  if (state.running) {
    return (
      <main style={{ maxWidth: 860, margin: '0 auto', padding: 24, textAlign: 'left' }}>
        <h1 style={{ fontSize: 26 }}>今日のページを作っている</h1>
        <p>このタブは閉じてもよい。裏で作り続ける。</p>
        {state.phase && (
          <p>
            <strong>段階：{state.phase}</strong> {state.detail}
          </p>
        )}
        {state.narration && <p style={{ whiteSpace: 'pre-wrap' }}>{state.narration}</p>}
        {state.logs.length > 0 && (
          <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, opacity: 0.75 }}>
            {state.logs.join('\n')}
          </pre>
        )}
      </main>
    );
  }

  // まだ1度も作っていない。
  if (!renderedCode) {
    return (
      <div style={{ maxWidth: 560, margin: '14vh auto', padding: 24, fontFamily: 'system-ui' }}>
        <h1 style={{ fontSize: 26 }}>号外</h1>
        <p style={{ lineHeight: 1.6 }}>
          エージェントが閲覧履歴を読み、よく見ているページを開き、今日そこに載っている内容からページを書く。
        </p>
        {state.error && <p style={{ color: '#a02620' }}>{state.error}</p>}
        <button style={{ ...btn, marginTop: 16 }} onClick={() => build()}>
          今日のページを作る
        </button>
      </div>
    );
  }

  // 作ったページがある。画面いっぱいに出す。
  return (
    <div style={{ height: '100vh', width: '100vw' }}>
      <div style={{ position: 'fixed', top: 20, right: 20, zIndex: 999, display: 'flex', gap: 8 }}>
        <button style={btn} onClick={() => build()} title="いますぐ作り直す">
          ↻ 作り直す
        </button>
      </div>
      {state.error && (
        <div
          style={{
            position: 'fixed',
            top: 20,
            left: 20,
            right: 160,
            zIndex: 999,
            padding: '10px 14px',
            borderRadius: 6,
            background: '#fdeceb',
            border: '1px solid #f5c6cb',
            color: '#a02620',
            fontSize: 13,
          }}
        >
          <b>作るのに失敗した。</b> {state.error}
        </div>
      )}
      <HomepagePreview code={renderedCode} />
    </div>
  );
}

export default App;
