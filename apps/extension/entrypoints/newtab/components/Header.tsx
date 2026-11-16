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
 * 新しいタブの一番上に、いつも同じ形で出る帯。左に検索窓、右にリンクとボタン。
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
      <form className="hdr-search" role="search" onSubmit={search}>
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="ウェブを検索"
          aria-label="ウェブを検索"
        />
      </form>
      <nav className="hdr-links" aria-label="よく行く場所">
        {LINKS.map((link) => (
          <a key={link.url} href={link.url}>
            {link.label}
          </a>
        ))}
      </nav>
      {children && <div className="hdr-actions">{children}</div>}
    </header>
  );
}
