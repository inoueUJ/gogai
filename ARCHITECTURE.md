# 仕組み

サーバーは無い。登場するのは4つで、そのうち2つは自分のブラウザの中にいる。

| 登場するもの | 動く場所 | すること |
| --- | --- | --- |
| **拡張機能の裏側**（service worker） | 自分のブラウザ | 作る仕事の本体。Anthropic からの出来事の流れを聞き続け、`getHistory` と `getPageHtml` を動かし、ページの HTML を送り、できたページを保存する |
| **新しいタブ** | 自分のブラウザ | 見るだけの画面。裏側とつながって、進み具合と、できたページを出す |
| **エージェントの進行役** | Anthropic | エージェントを回す。やりとりを全部記録する。道具を使いたいときに `agent.custom_tool_use` を出す |
| **セッションの作業場** | Anthropic | 送られたページを `read` `grep` `glob` で読み、`write` でページを書く |

<!-- TODO（いのうぇい）：この4つの分け方で、一番「なるほど」と思った所を1、2行。材料は docs/notes/05、08 -->

## 1回作るときの流れ

```mermaid
sequenceDiagram
    participant W as 拡張機能の裏側
    participant A as Anthropic（進行役）
    participant S as 作業場

    W->>A: sessions.create
    W->>A: events.stream（先に聞き始める）
    W->>A: user.message（頼む）
    A-->>W: custom_tool_use（getHistory）
    Note over W: chrome.history を読み、<br/>サイトごとにまとめて30件に削る
    W->>A: custom_tool_result
    A-->>W: custom_tool_use（getPageHtml）
    Note over W: 自分のブラウザでページを開き、<br/>HTML を掃除する
    W->>S: files.upload + resources.add
    W->>A: custom_tool_result（置いた場所を伝える）
    A->>S: grep / read / write
    A-->>W: status_idle（end_turn）
    W->>S: files.list → homepage.tsx を受け取る
    W->>A: 送ったファイルとセッションを消す
```

2つの道具（`getHistory`、`getPageHtml`）は、Anthropic 側ではなく拡張機能の中で動く。`chrome.history` と `chrome.tabs` が要るからだ。Anthropic は「使いたい」という出来事を出して、同じ通信の上で返事を待つだけ。外から拡張機能に入ってくる通信は無く、公開している入口も無い。

## 守っている4つの決まり

`packages/agent-core/orchestrator.ts` の中に、「決まり1〜4」という印で書いてある。

1. **先に聞き始めてから、頼む。** 逆にすると、最初の出来事を聞き逃す。
2. **道具を頼まれたら、必ず返事をする。** 失敗しても `is_error: true` を付けて返す。返事をしないと、セッションは永遠に待つ。
3. **`status_idle` だけでは終わりにしない。** 道具の返事を待つときも idle になる。終わりは、`status_terminated` か、理由が `requires_action` ではない idle。
4. **最後に必ず片付ける。** 成功でも失敗でも、`finally` で、送ったファイルとセッションを消す。

<!-- TODO（いのうぇい）：4つのうち、破ると何が起きるかを自分で見たものがあれば書く。材料は docs/notes/05、09 -->

## 裏側を止めない工夫

Chrome は、何もしていない service worker を約30秒で眠らせる。作る仕事は、ほとんどの時間がモデルの返事待ちだ。

- **作っている間**は、20秒ごとに自分で小さな呼び出し（`runtime.getPlatformInfo`）をして、眠りのタイマーを戻す。
- **1分ごとの目覚まし**（`chrome.alarms`）が `BuildManager.tick()` を呼ぶ。保存してある `activeSessionId` があれば、続きから再開する。
- **同じ目覚まし**が、朝の自動作成も見ている（`lib/auto-rebuild.ts`）。朝5時から12時の間に、1日1回。

再開は、記録の読み直しでやる。覚えているのはセッションの ID だけ。やりとりは Anthropic 側に全部残っているので、最初から読み直し、「頼まれたのに返事をしていない道具」を見つけて答え、続きを聞く。通信が切れたときも同じ手順で、20回までつなぎ直す。

## タブは見るだけ

新しいタブは、裏側と1本の線（port）でつながる。決まった形のメッセージ（`lib/protocol.ts`）で、まず今の様子を丸ごと受け取り、あとは変わった分だけを受け取る。タブをいくつ開いても、同じ仕事が見える。同時に2つ作り始めることはない。

今の様子は、間をあけて保存もしている。裏側が眠っている間に開いたタブでも、すぐに絵が出る。

できたページは、モデルが書いたコードだ。だから拡張機能のページの中では動かさず、拡張機能の中の sandbox ページ（`entrypoints/preview.sandbox/`）を iframe で開いて、そこで動かす。sandbox ページは、文字列をコードとして動かせる代わりに、`chrome.*` を持たず、出どころが「どこでもない」。API キーにも履歴にも手が届かない。決まり（CSP）で `fetch` などの通信も止めてある。React は拡張機能に入っているので、新しいタブを開くたびに通信を待つことが無い。保存するのは元の TSX で、出すときに JS に直し、`postMessage` で渡す。

## 外に出すものと、守り

読ませないサイトの一覧は、頼み方の文ではなく、道具のコードの中で守っている（`packages/agent-core/site-filter.ts`）。止める場所は3つある。

| 止める場所 | すること |
| --- | --- |
| 1. 履歴をまとめる前 | 一覧にあるサイトを除く。「全部で何サイト見たか」の数からも除く |
| 2. ページを開く前 | 一覧にある URL と、http・https でない URL は、ブラウザに渡さない |
| 3. 送る前 | 開いた後の本当の URL で、もう一度確かめる。転送された先が一覧にあれば、送らない |

- `localhost` や家の中のネットワークのアドレスは、一覧に関係なく止める。名前が外向きでも、中身が中のアドレスから来ていたら、送る前に止める（`webRequest` で見るだけ。通信は変えない）。
- やりとりの記録と送ったファイルは、消すまで Anthropic 側に残る。だから決まり4がある。`pnpm agent:retention` で確かめられる。
- API キーは `chrome.storage.local` にある。暗号化はされず、このブラウザのプロフィールを触れる人なら読める。自分で使う道具だから許している。**このまま Chrome ウェブストアに出してはいけない。** 出すなら、キーを自分のサーバーの後ろに移す。

## ファイルの地図

```
packages/agent-core/      考える部分。chrome.* も node:* も読み込まない
  orchestrator.ts         runHomepageBuild：セッションの始めから片付けまで
  setup.ts                エージェントと環境を1回だけ作り、ID を覚える
  prompt.ts               エージェントへの指示と、毎回の頼み方
  schemas.ts              2つの道具の、入力の形
  history-digest.ts       履歴を、送れる大きさに削る
  site-filter.ts          読ませないサイトの判定
  types.ts                BrowserBridge、KVStore などの約束

apps/extension/           Chrome の拡張機能（WXT + React）
  entrypoints/
    background.ts         裏側。BuildManager を持ち、目覚ましを受ける
    scraper.content.ts    開いたページに入れる。下まで送って HTML を返す
    newtab/               新しいタブの画面
    preview.sandbox/      できたページを動かして絵にする sandbox ページ
  lib/
    build-manager.ts      作る仕事を1つだけ持つ。知らせる、起こし続ける、再開する
    browser-bridge.ts     agent-core との約束を、chrome.* で満たす
    history.ts            履歴をサイトごとにまとめて、順位を付ける
    scraper.ts            ページを裏の窓で開き、HTML を掃除する
    protocol.ts           タブと裏側のメッセージの形、5つの段階
    auto-rebuild.ts       朝に作り直すかどうかの判断
    storage.ts            chrome.storage の鍵の一覧、設定、できたページ
    transpile.ts          TSX を JS に直す
    preview.ts            新しいタブと sandbox ページの、メッセージの形

harness/                  Bun で動く、試すための道具
```

`agent-core` が Chrome を知らないのは、2つの約束（`BrowserBridge`、`KVStore`）のおかげだ。拡張機能は `chrome.*` で、`harness` は決まった履歴と `fetch` で、同じ約束を満たす。だから同じ本体を、Chrome の外で試せる。ただし `harness` は、ログインが要るページを取れない。`getPageHtml` を自分のブラウザで動かす理由が、そこにある。

## はまりやすい所

- **置いた場所は、返ってきた `mount_path` を伝える。** 頼んだ場所ではない。どう頼んでも `/mnt/session/uploads/` の下に置き直される。違う場所を伝えると、エージェントは無いファイルを探す。
- **返事に付ける ID の名前は `custom_tool_use_id`。** `tool_use_id` ではない。
- **終わったかの確かめは、2回目に見た出来事でもやる。** 同じ出来事を飛ばすときに確かめまで飛ばすと、読み直しで先に届いていた「終わり」を見逃す。
- **`event_start` と `event_delta` には ID が無い。** 同じ出来事かを確かめる前に除く。
- **`files.upload()` に `purpose` は要らない。** `{ file }` だけ。

## 確かめ方

コマンドの一覧は [README](./README.md#コマンド) にある。