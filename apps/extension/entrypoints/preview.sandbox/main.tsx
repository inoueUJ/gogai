/**
 * エージェントが書いたページを、絵にする場所。
 *
 * ここは manifest の sandbox ページ。ふつうの拡張機能のページと、3つ違う。
 *   - 文字列をコードとして動かせる（ふつうのページでは禁じられている）。
 *   - chrome.* が無い。保存してあるもの（API キー、履歴）に手が届かない。
 *   - 出どころ（origin）が、どこでもない（"null"）。
 * 何でも動かせる代わりに、何も持っていない。だから、モデルが書いたコードを動かしてよい。
 * さらに wxt.config.ts の決まり（CSP）で、ここからの通信を止めてある。
 *
 * React は拡張機能に入っているものを使う。だから、絵にするのに通信は要らない。
 * 動かし方は harness/verify-homepage.ts と同じ。React だけを使える CommonJS として動かす。
 */
import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import type { PreviewMsg, SandboxMsg } from '@/lib/preview';

import '@/assets/tokens.css';
import './page.css';

/** コードを動かして、ページの部品を取り出す。 */
function evaluate(code: string): React.ElementType {
  const module = { exports: {} as Record<string, unknown> };
  const require = (name: string) => {
    // prompt.ts が許しているのは React だけ。ほかを読み込もうとしたら、理由を出して止める。
    if (name === 'react') return React;
    throw new Error(`ページが "${name}" を読み込もうとした。使えるのは React だけ。`);
  };
  new Function('require', 'module', 'exports', 'React', code)(require, module, module.exports, React);
  const Homepage = module.exports.default ?? module.exports.PersonalizedHomepage;
  if (typeof Homepage !== 'function') throw new Error('ページの部品（default export）が見つからない。');
  return Homepage as React.ElementType;
}

function Failure({ error }: { error: unknown }) {
  return (
    <div className="g-failure">
      <h1>このページは表示できなかった</h1>
      <p>上の「作り直す」で、新しいページを作る。</p>
      <pre>{error instanceof Error ? error.message : String(error)}</pre>
    </div>
  );
}

/** 絵にしている途中で投げられた失敗を受ける。真っ白にしないで、理由を出す。 */
class Boundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[preview] ページが、絵にしている途中で失敗した', error, info.componentStack);
  }

  override render() {
    return this.state.error ? <Failure error={this.state.error} /> : this.props.children;
  }
}

const root = createRoot(document.getElementById('root')!);
let generation = 0;

/**
 * 中身の高さを、親に知らせる。親は枠をその高さにするので、枠の中にスクロールが出ない。
 *
 * 知らせるのは、枠の高さが変わっていないのに、中身の高さが変わったときだけ（絵にし終わった、
 * 画像が届いた、幅が変わった）。枠の高さと一緒に中身も変わったときは、知らせない。
 * ページが「画面の高さ（100vh）＋余白」のように枠に合わせて伸びる作りだと、枠を伸ばすたびに中身も
 * 伸びて、追いかけっこが終わらないから。そのときは、はみ出した少しの分だけ、枠の中でスクロールする。
 */
const MAX_REPORTS = 100; // 高さが動き続けるページでも、親を振り回し続けないための上限
let reports = 0;
let last: { height: number; viewport: number } | null = null;

function reportHeight() {
  // body の高さは、中身そのものの高さ。枠より短いページでも、枠の高さに丸められない。
  const height = Math.ceil(Math.max(document.body.scrollHeight, document.body.offsetHeight));
  const viewport = window.innerHeight;
  const before = last;
  last = { height, viewport };
  if (before && (height === before.height || viewport !== before.viewport)) return;
  if (reports++ >= MAX_REPORTS) return;
  const msg: SandboxMsg = { kind: 'height', height };
  window.parent.postMessage(msg, new URL(location.href).origin);
}

new ResizeObserver(reportHeight).observe(document.body);
// 枠の高さが変わったことを、覚えておくため（知らせはしない）。
window.addEventListener('resize', reportHeight);

window.addEventListener('message', (event: MessageEvent<PreviewMsg>) => {
  // 聞くのは、この枠を開いた親（新しいタブ）からの頼みだけ。
  if (event.source !== window.parent || event.data?.kind !== 'render') return;
  let content: ReactNode;
  try {
    const Homepage = evaluate(event.data.code);
    content = <Homepage />;
  } catch (err) {
    console.error('[preview] ページを動かせなかった', err);
    content = <Failure error={err} />;
  }
  // 毎回、新しい key にする。前のページの失敗が、次のページに残らないように。
  root.render(<Boundary key={++generation}>{content}</Boundary>);
});

// 聞く準備ができてから、親に知らせる。親は、これを待ってからコードを送る。
// 自分の出どころは "null" だが、置いてある場所（location）は拡張機能のもの。宛先は、そこに絞る。
const ready: SandboxMsg = { kind: 'ready' };
window.parent.postMessage(ready, new URL(location.href).origin);
