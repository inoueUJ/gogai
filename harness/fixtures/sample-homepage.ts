/**
 * 決まりどおりに書いた、見本のページ。中身は作りもの（確かめ用）。
 * テストと、拡張機能の確かめ（test-extension.ts）で使う。エージェントには見せない。
 */
export const SAMPLE_HOMEPAGE = `import React from 'react';

export default function PersonalizedHomepage() {
  return (
    <div className="g-page">
      <section className="g-block g-wide">
        <h3>今日の締め切り</h3>
        <ul>
          <li>
            <a href="https://events.example.org/conf-2026/cfp">確かめ用カンファレンスの発表の募集が、今日の 23:59 で終わる</a>
            <small>確かめ用のイベントサイト</small>
          </li>
        </ul>
      </section>
      <section className="g-block">
        <h3>追っている人から</h3>
        <ul>
          <li>
            <a href="https://social.example.org/person1/status/111">確かめ用の道具に、新しい機能を足した。設定の画面から使える。</a>
            <small>確かめ用の人1（@person1）</small>
          </li>
          <li>
            <a href="https://social.example.org/person2/status/222">長い仕事の前に計画を書かせると、やり直しが減る。</a>
            <small>確かめ用の人2（@person2）</small>
          </li>
        </ul>
      </section>
      <section className="g-block">
        <h3>確かめ用のニュースサイト</h3>
        <ul>
          <li>
            <a href="https://news.example.org/items/1">確かめ用の見出し その1</a>
            <p>見出しだけでは分かりにくいときに付ける、補足の一行。</p>
          </li>
          <li>
            <a href="https://news.example.org/items/2">確かめ用の見出し その2</a>
          </li>
          <li>
            <a href="https://news.example.org/items/3">確かめ用の見出し その3。長い見出しは、列の幅で折り返して、2行になる</a>
          </li>
        </ul>
      </section>
      <section className="g-block">
        <h3>確かめ用の技術ブログ</h3>
        <ul>
          <li>
            <a href="https://blog.example.org/posts/a">確かめ用の記事 その1</a>
          </li>
          <li>
            <a href="https://blog.example.org/posts/b">確かめ用の記事 その2</a>
            <p>英語の見出しを、そのままの意味で日本語にしたもの。</p>
          </li>
        </ul>
      </section>
      <section className="g-block">
        <h3>同じ話題を、2つのサイトから</h3>
        <ul>
          <li>
            <a href="https://news.example.org/items/4">確かめ用の話題を伝える記事</a>
            <small>確かめ用のニュースサイト</small>
          </li>
          <li>
            <a href="https://forum.example.org/threads/9">同じ話題についての議論</a>
            <small>確かめ用の掲示板</small>
          </li>
        </ul>
      </section>
    </div>
  );
}
`;
