import { useCallback, useEffect, useState } from 'react';

import { DEFAULT_BLOCKED_SITES, DEFAULT_MODEL, type HomepageModel } from '@gogai/agent-core';

import { BUILD_STEPS, type ReplaceKeyRequest, type ReplaceKeyResult } from '@/lib/protocol';
import { KEYS, extensionStore, loadHomepage, loadSettings, saveSetting } from '@/lib/storage';
import { toRenderable } from '@/lib/transpile';

import { ApiKeySetup } from './components/ApiKeySetup';
import { BuildProgress } from './components/BuildProgress';
import { Header } from './components/Header';
import { HomepagePreview } from './components/HomepagePreview';
import { SettingsModal } from './components/SettingsModal';
import { btn, errorBox, headerBtn } from './components/ui';
import { useHomepageBuild } from './useHomepageBuild';

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [blockedSites, setBlockedSites] = useState<string[]>(DEFAULT_BLOCKED_SITES);
  const [model, setModel] = useState<HomepageModel>(DEFAULT_MODEL);
  const [autoRebuild, setAutoRebuild] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  /** 変換を済ませた、表示できる形のページ。表示用の sandbox に渡す。 */
  const [renderedCode, setRenderedCode] = useState<string | null>(null);
  /** 途中で止まったままのセッション。「続きを再開」として出す。 */
  const [resumable, setResumable] = useState<string | null>(null);
  /** 前のページを出したまま作り直しているとき、進み具合の画面を上にかぶせるか。 */
  const [viewProgress, setViewProgress] = useState(false);
  /** 閉じた失敗の知らせ。同じ知らせが、いつまでも残らないようにする。 */
  const [dismissedError, setDismissedError] = useState<string | null>(null);

  // 作る仕事は、裏の service worker がやる。このタブは、様子を聞いて写すだけ。
  const { state, build, cancel } = useHomepageBuild((code) => setRenderedCode(toRenderable(code)));

  // 作り終わったら、ページの表示に戻る。
  useEffect(() => {
    if (!state.running) setViewProgress(false);
  }, [state.running]);

  // 保存してあるキーと、前に作ったページと、やりかけのセッションを読む。
  // 朝の自動作成は、タブを開くことではなく、裏の目覚ましが始める。
  useEffect(() => {
    (async () => {
      try {
        const [settings, homepage, activeSession] = await Promise.all([
          loadSettings(),
          loadHomepage(),
          extensionStore.get<string>(KEYS.activeSessionId),
        ]);
        setApiKey(settings.apiKey);
        setSystemPrompt(settings.systemPrompt);
        setBlockedSites(settings.blockedSites);
        setModel(settings.model);
        setAutoRebuild(settings.autoRebuild);
        setResumable(activeSession ?? null);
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

  // キーの入れ替えは、裏に頼む。途中のセッションの持ち主は裏なので、片付けも裏がやる。
  const replaceKey = useCallback(async (key: string): Promise<ReplaceKeyResult> => {
    const request: ReplaceKeyRequest = { kind: 'replaceApiKey', key };
    try {
      const result = (await browser.runtime.sendMessage(request)) as ReplaceKeyResult | undefined;
      if (!result) return { ok: false, error: '裏から返事が無かった。前のキーのままにした。' };
      if (result.ok) {
        setApiKey(key);
        setResumable(null); // 途中のセッションは、もう忘れた。
      }
      return result;
    } catch (err) {
      return { ok: false, error: `裏に頼めなかった（${err instanceof Error ? err.message : String(err)}）。` };
    }
  }, []);

  // 注文とサイトの一覧は、ページの中身を決める。だから保存したら、すぐ作り直す。
  const savePrompt = useCallback(
    async (prompt: string, sites: string[]) => {
      await Promise.all([saveSetting('systemPrompt', prompt), saveSetting('blockedSites', sites)]);
      setBlockedSites(sites);
      setSystemPrompt(prompt);
      setShowSettings(false);
      setRenderedCode(null);
      build();
    },
    [build],
  );

  // この2つは、選んだ瞬間に保存するだけ。裏は、次に起きたときか、次に作るときに読む。
  const changeModel = useCallback(async (next: HomepageModel) => {
    setModel(next);
    await saveSetting('model', next);
  }, []);
  const toggleAutoRebuild = useCallback(async (next: boolean) => {
    setAutoRebuild(next);
    await saveSetting('autoRebuild', next);
  }, []);

  if (loading) return <div style={{ padding: 20, textAlign: 'center' }}>読み込み中…</div>;
  if (!apiKey) return <ApiKeySetup onSave={saveKey} />;

  // 戻れるページが無いときは、作っている様子がタブ全体を使う。
  if (state.running && (!renderedCode || viewProgress)) {
    return (
      <div className="shell">
        <Header />
        <div className="shell-main">
          <BuildProgress
            state={state}
            onCancel={cancel}
            onBack={renderedCode ? () => setViewProgress(false) : undefined}
          />
        </div>
      </div>
    );
  }

  // まだ1度も作っていない。
  if (!renderedCode) {
    return (
      <div className="shell">
        <Header />
        <div className="shell-main">
          <div style={{ maxWidth: 560, margin: '14vh auto', padding: 24, fontFamily: 'system-ui' }}>
            <h1 style={{ fontSize: 26 }}>号外</h1>
            <p style={{ color: '#555', lineHeight: 1.6 }}>
              エージェントが閲覧履歴を読み、よく見ているページを開き、今日そこに載っている内容からページを書く。
            </p>
            {state.error && (
              <div style={{ ...errorBox, margin: '16px 0', padding: 12, borderRadius: 4 }}>{state.error}</div>
            )}
            <div style={{ display: 'flex', gap: 12, marginTop: 16 }}>
              <button style={btn} onClick={() => build()}>
                今日のページを作る
              </button>
              {resumable && (
                <button style={{ ...btn, backgroundColor: '#555' }} onClick={() => build({ resume: true })}>
                  続きを再開
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const showError = state.error && dismissedError !== state.error;

  // 作ったページがある。帯の下いっぱいに出す。
  return (
    <div className="shell">
      <Header>
        {state.running ? (
          // 裏で作っている最中（このタブから、別のタブから、どちらでも）。
          // いまのページを見たまま、進み具合ものぞけるようにする。
          <button
            style={{ ...headerBtn, backgroundColor: '#0a7', display: 'flex', alignItems: 'center', gap: 8 }}
            onClick={() => setViewProgress(true)}
            title="進み具合を見る"
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 'white',
                animation: 'hb-pulse 1.2s ease-in-out infinite',
              }}
            />
            作っている… {Math.min(state.stepIndex + 1, BUILD_STEPS.length)}/{BUILD_STEPS.length}
          </button>
        ) : (
          <button style={headerBtn} onClick={() => build()} title="いますぐ作り直す">
            ↻ 作り直す
          </button>
        )}
        <button style={headerBtn} onClick={() => setShowSettings(true)} title="ページを自分好みにする">
          ⚙️ 設定
        </button>
      </Header>

      <div className="shell-main">
        {showError && (
          <div
            style={{
              ...errorBox,
              position: 'absolute',
              top: 12,
              left: 20,
              right: 20,
              zIndex: 999,
              padding: '10px 14px',
              borderRadius: 6,
              display: 'flex',
              alignItems: 'flex-start',
              gap: 12,
            }}
          >
            <span style={{ flex: 1 }}>
              <b>作るのに失敗した。</b> {state.error}
            </span>
            <button style={{ ...btn, padding: '4px 10px', backgroundColor: '#a02620' }} onClick={() => build()}>
              もう一度
            </button>
            <button
              onClick={() => setDismissedError(state.error)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#a02620',
                cursor: 'pointer',
                fontSize: 16,
                lineHeight: 1,
              }}
              title="閉じる"
            >
              ✕
            </button>
          </div>
        )}

        <HomepagePreview code={renderedCode} />
      </div>

      {showSettings && (
        <SettingsModal
          initialPrompt={systemPrompt}
          blockedSites={blockedSites}
          apiKey={apiKey}
          onReplaceKey={replaceKey}
          model={model}
          onChangeModel={changeModel}
          autoRebuild={autoRebuild}
          onToggleAutoRebuild={toggleAutoRebuild}
          onClose={() => setShowSettings(false)}
          onSave={savePrompt}
        />
      )}
    </div>
  );
}

export default App;
