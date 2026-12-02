import { useCallback, useEffect, useState } from 'react';

import {
  DEFAULT_BLOCKED_SITES,
  DEFAULT_MODEL,
  type HomepageModel,
  type PageModel,
  type PinnedGroup,
  type PinnedInfo,
} from '@gogai/agent-core';

import { describeBuiltAt } from '@/lib/built-at';
import { faviconUrl } from '@/lib/favicon';
import { BUILD_STEPS, type ReplaceKeyRequest, type ReplaceKeyResult } from '@/lib/protocol';
import { KEYS, extensionStore, loadHomepage, loadPinnedInfo, loadSettings, saveSetting } from '@/lib/storage';

import { ApiKeySetup } from './components/ApiKeySetup';
import { BuildProgress } from './components/BuildProgress';
import { Header } from './components/Header';
import { Paper } from './components/Paper';
import { SettingsModal } from './components/SettingsModal';
import { useHomepageBuild } from './useHomepageBuild';

function App() {
  const [loading, setLoading] = useState(true);
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [blockedSites, setBlockedSites] = useState<string[]>(DEFAULT_BLOCKED_SITES);
  const [pinnedUrls, setPinnedUrls] = useState<string[]>([]);
  const [pinnedGroups, setPinnedGroups] = useState<PinnedGroup[]>([]);
  /** 必ず読むページの、名前と読み方。前に作ったときに分かったこと。設定の札に出す。 */
  const [pinnedInfo, setPinnedInfo] = useState<PinnedInfo>({});
  const [model, setModel] = useState<HomepageModel>(DEFAULT_MODEL);
  const [autoRebuild, setAutoRebuild] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  /** いま出している紙面。 */
  const [page, setPage] = useState<PageModel | null>(null);
  /** いま出しているページを作った時刻。 */
  const [builtAt, setBuiltAt] = useState<string | null>(null);
  /** 途中で止まったままのセッション。「続きを再開」として出す。 */
  const [resumable, setResumable] = useState<string | null>(null);
  /** 前のページを出したまま作り直しているとき、進み具合の画面を上にかぶせるか。 */
  const [viewProgress, setViewProgress] = useState(false);
  /** 閉じた失敗の知らせ。同じ知らせが、いつまでも残らないようにする。 */
  const [dismissedError, setDismissedError] = useState<string | null>(null);

  // 作る仕事は、裏の service worker がやる。このタブは、様子を聞いて写すだけ。
  const { state, build, cancel } = useHomepageBuild((next) => {
    setPage(next);
    setBuiltAt(new Date().toISOString());
    // 作り終わると、必ず読むページの名前と読み方が、新しく分かっている。読み直す。読めなくても、紙面は出す。
    loadPinnedInfo().then(setPinnedInfo, () => {});
  });

  // 作り終わったら、ページの表示に戻る。
  useEffect(() => {
    if (!state.running) setViewProgress(false);
  }, [state.running]);

  // 保存してあるキーと、前に作ったページと、やりかけのセッションを読む。
  // 朝の自動作成は、タブを開くことではなく、裏の目覚ましが始める。
  useEffect(() => {
    (async () => {
      try {
        const [settings, homepage, activeSession, info] = await Promise.all([
          loadSettings(),
          loadHomepage(),
          extensionStore.get<string>(KEYS.activeSessionId),
          loadPinnedInfo(),
        ]);
        setApiKey(settings.apiKey);
        setBlockedSites(settings.blockedSites);
        setPinnedUrls(settings.pinnedUrls);
        setPinnedGroups(settings.pinnedGroups);
        setPinnedInfo(info);
        setModel(settings.model);
        setAutoRebuild(settings.autoRebuild);
        setResumable(activeSession ?? null);
        if (homepage) {
          setPage(homepage.page);
          setBuiltAt(homepage.timestamp);
        }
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

  // 読まないサイトと、必ず読むページ（と、その枠）は、ページの中身を決める。だから保存したら、すぐ作り直す。
  const saveSources = useCallback(
    async (sites: string[], pages: string[], groups: PinnedGroup[]) => {
      await Promise.all([
        saveSetting('blockedSites', sites),
        saveSetting('pinnedUrls', pages),
        saveSetting('pinnedGroups', groups),
      ]);
      setBlockedSites(sites);
      setPinnedUrls(pages);
      setPinnedGroups(groups);
      setShowSettings(false);
      setPage(null);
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

  // 設定は、どの画面の帯からも開ける。紙面がまだ無いときも（最初の1枚の前に「必ず読むページ」を入れたい）、
  // 作っている最中も。初めは紙面がある画面にしか無く、紙面が無いと設定に行けなかった。
  const header = (
    <Header>
      <button className="text-btn" onClick={() => setShowSettings(true)}>
        設定
      </button>
    </Header>
  );
  const settings = showSettings && (
    <SettingsModal
      blockedSites={blockedSites}
      pinnedUrls={pinnedUrls}
      pinnedGroups={pinnedGroups}
      pinnedInfo={pinnedInfo}
      apiKey={apiKey}
      onReplaceKey={replaceKey}
      model={model}
      onChangeModel={changeModel}
      autoRebuild={autoRebuild}
      onToggleAutoRebuild={toggleAutoRebuild}
      onClose={() => setShowSettings(false)}
      onSave={saveSources}
    />
  );

  // 戻れるページが無いときは、作っている様子がタブ全体を使う。
  if (state.running && (!page || viewProgress)) {
    return (
      <div className="shell">
        {header}
        <div className="shell-main">
          <BuildProgress
            state={state}
            onCancel={cancel}
            onBack={page ? () => setViewProgress(false) : undefined}
          />
        </div>
        {settings}
      </div>
    );
  }

  // まだ1度も作っていない（か、前の形のページしか無い）。
  if (!page) {
    return (
      <div className="shell">
        {header}
        <div className="shell-main">
          <div className="intro">
            <h1>号外</h1>
            <p>
              エージェントが閲覧履歴と「必ず読むページ」を読み、今日の記事を選ぶ。号外が、それをサイトごとの紙面にする。
            </p>
            {state.error && (
              <div className="notice" role="alert">
                <span>{state.error}</span>
              </div>
            )}
            <div className="intro-actions">
              <button className="solid-btn" onClick={() => build()}>
                今日のページを作る
              </button>
              {resumable && (
                <button className="box-btn" onClick={() => build({ resume: true })}>
                  続きを再開
                </button>
              )}
            </div>
          </div>
        </div>
        {settings}
      </div>
    );
  }

  const showError = state.error && dismissedError !== state.error;

  // 作った紙面がある。帯の下に、作った時刻と「作り直す」、その下に紙面。スクロールは、この画面全体の1本だけ。
  return (
    <div className="shell">
      {header}

      <main className="shell-main shell-page">
        <section className="sec" aria-label="今日の紙面">
          <div className="sec-head">
            <div className="sec-head-row">
              <div className="sec-title">
                <p>{autoRebuild ? 'AI が毎朝 1 回まとめる。' : 'AI がまとめた（毎朝の自動作成は切ってある）。'}</p>
              </div>
              {/* 作り直すボタンは、それが効く相手（この段）の見出しの横に置く。 */}
              <div className="sec-tools">
                {state.running ? (
                  // 裏で作っている最中（このタブから、別のタブから、どちらでも）。
                  // いまのページを見たまま、進み具合ものぞけるようにする。
                  <button className="box-btn" onClick={() => setViewProgress(true)}>
                    作っている最中（{Math.min(state.stepIndex + 1, BUILD_STEPS.length)}/{BUILD_STEPS.length}
                    ）。進み具合を見る
                  </button>
                ) : (
                  <>
                    {builtAt && <span>{describeBuiltAt(builtAt, new Date())}</span>}
                    <button className="box-btn" onClick={() => build()} title="いますぐ作り直す">
                      作り直す
                    </button>
                  </>
                )}
              </div>
            </div>

            {showError && (
              <div className="notice" role="alert">
                <span>
                  <b>作るのに失敗した。</b> {state.error}
                </span>
                <button className="box-btn" onClick={() => build()}>
                  もう一度
                </button>
                <button className="text-btn" onClick={() => setDismissedError(state.error)}>
                  閉じる
                </button>
              </div>
            )}
          </div>

          <Paper page={page} iconFor={faviconUrl} />
        </section>
      </main>

      {settings}
    </div>
  );
}

export default App;
