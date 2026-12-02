import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import {
  MAX_PAGES_PER_CALL,
  MAX_PINNED_URLS,
  addPinnedUrls,
  moveItem,
  parsePinnedUrls,
  type PinnedUrls,
} from "@gogai/agent-core";

/**
 * 設定の「必ず読むページ」。1つの URL が、1行の札。
 *
 * - 上にある札ほど、紙面の上に出る（page-model.ts が、貼った順にセクションを並べる）。だから番号を出す。
 * - 左の点々をつまんで、並べ替える。点々にキーを合わせて、上下の矢印キーでも動く。
 * - ここで触っても、まだ下書き。保存は、ダイアログの「保存して作り直す」がやる。
 *
 * ブラウザの機能（chrome.*）には触らない。アイコンの場所は、呼ぶ側が iconFor で渡す。
 * そのおかげで、Chrome の外（harness/pinned-list.test.ts）でも描いて確かめられる。
 */

type IconFor = (pageUrl: string) => string;

/** サイトの一番上。アイコンを借りる先。フィードの URL そのものは、Chrome が絵を覚えていない。 */
const siteHome = (url: string): string => {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return url;
  }
};

/** 札に出す字。https:// と、末尾の / は、読むのに要らない。 */
const shortUrl = (url: string): string => url.replace(/^https?:\/\//i, "").replace(/\/$/, "");

export function PinnedList({
  urls,
  blockedSites,
  onChange,
  iconFor,
}: {
  /** いまの一覧。上から順。 */
  urls: string[];
  /** いま書いてある「読まないサイト」。入っているページの札は、「読まない」と出す。 */
  blockedSites: string[];
  onChange: (next: string[]) => void;
  iconFor: IconFor;
}) {
  const [text, setText] = useState("");
  const [problems, setProblems] = useState<PinnedUrls["rejected"]>([]);
  /** 点々を押している札。その間だけ、札をつまめる。札のどこを押してもつまめると、URL の字を選べなくなる。 */
  const [grabbed, setGrabbed] = useState<number | null>(null);
  /** つまんで動かしている札。 */
  const [dragging, setDragging] = useState<number | null>(null);
  /** 落とす場所。0 は一番上、urls.length は一番下。 */
  const [gap, setGap] = useState<number | null>(null);
  /** 矢印キーで動かしたあと、キーを合わせ直す札。並べ替えると、キーが外れるため。 */
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const grips = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (focusAt === null) return;
    grips.current[focusAt]?.focus();
    setFocusAt(null);
  }, [focusAt]);

  // 点々を押したまま、札の外で指を離すことがある。どこで離しても、つまめる印を下ろす。
  // つまんで動かし始めると、この合図は来ない。そのときは、動かし終わり（onDragEnd）で下ろす。
  useEffect(() => {
    if (grabbed === null) return;
    const release = () => setGrabbed(null);
    window.addEventListener("pointerup", release);
    return () => window.removeEventListener("pointerup", release);
  }, [grabbed]);

  const full = urls.length >= MAX_PINNED_URLS;

  const addLines = (lines: string[], keepText: boolean) => {
    const result = addPinnedUrls(urls, lines, blockedSites);
    onChange(result.urls);
    setProblems(result.rejected);
    // 1行だけ打って足せなかったときは、直せるように欄に残す。
    setText(keepText && result.rejected.length ? text : "");
  };

  const addTyped = () => {
    if (text.trim()) addLines([text], true);
  };

  // 1行の欄は、貼った字の改行を捨てる。何行かまとめて貼ったときは、ここで受けて、1行ずつ足す。
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!/[\r\n]/.test(pasted)) return;
    event.preventDefault();
    addLines(pasted.split(/\r?\n/), false);
  };

  const remove = (index: number) => {
    onChange(urls.filter((_, i) => i !== index));
    setProblems([]);
  };

  const stopDrag = () => {
    setGrabbed(null);
    setDragging(null);
    setGap(null);
  };

  const onDragOver = (event: DragEvent<HTMLLIElement>, index: number) => {
    if (dragging === null) return; // ほかの所からつまんできたもの（字、ファイル）は、受けない。
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    setGap(event.clientY < box.top + box.height / 2 ? index : index + 1);
  };

  const onDrop = (event: DragEvent<HTMLUListElement>) => {
    if (dragging === null || gap === null) return;
    event.preventDefault();
    // 自分を抜くと、下の札が1つ上がる。だから、自分より下の場所は、1つ引く。
    onChange(moveItem(urls, dragging, gap > dragging ? gap - 1 : gap));
    stopDrag();
  };

  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : null;
    if (to === null) return;
    event.preventDefault();
    if (to < 0 || to >= urls.length) return;
    onChange(moveItem(urls, index, to));
    setFocusAt(to);
  };

  return (
    <div>
      <div className="pin-head">
        <span id="pinned-label">必ず読むページ</span>
        <span className="pin-count">
          {urls.length} / {MAX_PINNED_URLS}
        </span>
      </div>
      <p className="pin-note">
        上にあるものほど、紙面の上に出る。ページの URL でも、フィード（RSS、Atom）の URL でもよい。
      </p>

      {urls.length > 0 && (
        <ul className="pin-list" aria-labelledby="pinned-label" onDrop={onDrop}>
          {urls.map((url, index) => {
            const label = shortUrl(url);
            // 貼ったあとで「読まないサイト」に入れたページは、札を残したまま、読まないと出す。
            const problem = parsePinnedUrls([url], blockedSites).rejected[0]?.reason;
            const className = [
              "pin-row",
              dragging === index ? "dragging" : "",
              dragging !== null && gap === index ? "drop-before" : "",
              dragging !== null && gap === urls.length && index === urls.length - 1 ? "drop-after" : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <li
                key={url}
                className={className}
                draggable={grabbed === index}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  setDragging(index);
                }}
                onDragOver={(event) => onDragOver(event, index)}
                onDragEnd={stopDrag}
              >
                <button
                  type="button"
                  className="pin-grip"
                  ref={(el) => {
                    grips.current[index] = el;
                  }}
                  aria-label={`${index + 1}番目の ${label} を並べ替える。上下の矢印キーで動く`}
                  title="つまんで動かす（上下の矢印キーでも動く）"
                  onPointerDown={() => setGrabbed(index)}
                  onKeyDown={(event) => onGripKey(event, index)}
                >
                  <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
                    <circle cx="2" cy="2" r="1.5" />
                    <circle cx="8" cy="2" r="1.5" />
                    <circle cx="2" cy="8" r="1.5" />
                    <circle cx="8" cy="8" r="1.5" />
                    <circle cx="2" cy="14" r="1.5" />
                    <circle cx="8" cy="14" r="1.5" />
                  </svg>
                </button>
                <span className="pin-num">{index + 1}</span>
                <img className="pin-icon" src={iconFor(siteHome(url))} alt="" />
                <span className="pin-body">
                  <span className="pin-url" title={url}>
                    {label}
                  </span>
                  {problem && <span className="pin-problem">{problem}。読まない。</span>}
                </span>
                <button type="button" className="pin-remove" aria-label={`${label} を消す`} onClick={() => remove(index)}>
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 14 14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M3 3l8 8M11 3l-8 8" />
                  </svg>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="pin-add">
        <input
          type="text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            addTyped();
          }}
          placeholder={full ? `${MAX_PINNED_URLS}個入っている。足すには、どれかを消す` : "URL を貼る（何行かまとめて貼れる）"}
          aria-label="足す URL"
          aria-describedby="pinned-status"
          disabled={full}
        />
        <button type="button" onClick={addTyped} disabled={full || !text.trim()}>
          足す
        </button>
      </div>
      <p id="pinned-status" role="status" className={problems.length ? "pin-note bad" : "pin-note"}>
        {problems.map(({ line, reason }) => `足せなかった行：${line}（${reason}）。`).join("")}
      </p>

      <details className="pin-note pin-more">
        <summary>読み方と、窓が開くページについて</summary>
        <p>
          合わせて最大{MAX_PINNED_URLS}個。フィードは、窓を開かずに直接読む。履歴から選ぶページは減らない。
          ふつうのページ（SNS のリストなど）は、ログインしないと見えないものも読める。
          その代わり、読んでいる間（1ページ15秒ほど）、そのページの窓が前に出て、キー入力もそちらに向く。毎朝の自動作成でも出る。
          ふつうのページを書いた分だけ、履歴から選ぶページが減る（合わせて{MAX_PAGES_PER_CALL}ページまで）。
        </p>
      </details>
    </div>
  );
}
