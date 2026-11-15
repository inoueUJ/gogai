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

import { errorBox } from '../newtab/components/ui';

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
    <div style={{ maxWidth: 560, margin: '14vh auto', padding: 24, fontFamily: 'system-ui', lineHeight: 1.6 }}>
      <h1 style={{ fontSize: 22 }}>このページは表示できなかった</h1>
      <p style={{ color: '#555' }}>右上の「↻ 作り直す」で、新しいページを作る。</p>
      <pre style={{ ...errorBox, whiteSpace: 'pre-wrap', padding: 12, borderRadius: 4 }}>
        {error instanceof Error ? error.message : String(error)}
      </pre>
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
