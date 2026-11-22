import { useState, type FormEvent, type ReactNode } from "react";

/**
 * 右側に並べるリンク。上から順に、左から並ぶ。
 * 自分がよく行く場所に書き換えてよい。Google の右上のメニューそのものを呼ぶ道具は無いので、自分で並べる。
 */
const LINKS = [
  { label: "Gmail", url: "https://mail.google.com/" },
  { label: "カレンダー", url: "https://calendar.google.com/" },
  { label: "ドライブ", url: "https://drive.google.com/" },
  { label: "Gemini", url: "https://gemini.google.com/" },
  { label: "NotebookLM", url: "https://notebooklm.google.com/" },
  { label: "YouTube", url: "https://www.youtube.com/" },
] as const;

/**
 * そのサイトのアイコン（タブに出る絵）の場所。Chrome が覚えているものを借りる（favicon の権限）。
 * 絵そのものは、この拡張機能に入れていない。1度も開いたことの無いサイトは、地球儀の絵になる。
 */
function iconOf(pageUrl: string): string {
  return `chrome-extension://${browser.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=32`;
}

/**
 * 新しいタブの一番上に、いつも同じ形で出る帯。真ん中に検索窓、右にアイコンのリンクとボタン。
 * 形は、使ってみて決め直した（2026-11-18）。初めは「左に小さく四角い検索窓、右に字のリンク」だった。
 *
 * エージェントが書くページ（sandbox）の中ではなく、拡張機能自身の画面に置く。理由は2つ。
 * - sandbox は chrome.* を持たない。だから、中からは chrome.search を呼べない。
 * - ここは毎日同じ場所にあってほしい。作っている最中でも、まだ1枚も無くても出したい。
 */
export function Header({ children }: { children?: ReactNode }) {
  const [text, setText] = useState("");

  const search = (event: FormEvent) => {
    event.preventDefault();
    const query = text.trim();
    if (!query) return;
    // 検索先は決め打ちしない。Chrome の設定にある既定の検索エンジンで、このタブに結果を出す。
    void browser.search.query({ text: query, disposition: "CURRENT_TAB" });
  };

  return (
    <header className="hdr">
      {/* 左の空き。右と同じ幅の柱を置いて、検索窓を帯の真ん中に寄せる。 */}
      <div className="hdr-side" />
      <form className="hdr-search" role="search" onSubmit={search}>
        {/* 虫めがね。飾りなので、読み上げには出さない。 */}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" />
        </svg>
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="ウェブを検索"
          aria-label="ウェブを検索"
        />
      </form>
      <div className="hdr-side hdr-right">
        <nav className="hdr-links" aria-label="よく行く場所">
          {LINKS.map((link) => (
            // 絵だけだと、どこへ行くかが字で残らない。名前は、読み上げ（aria-label）と、乗せたときの札（title）で出す。
            <a key={link.url} href={link.url} title={link.label} aria-label={link.label}>
              <img src={iconOf(link.url)} alt="" width={20} height={20} />
            </a>
          ))}
        </nav>
        {children && <div className="hdr-actions">{children}</div>}
      </div>
    </header>
  );
}
