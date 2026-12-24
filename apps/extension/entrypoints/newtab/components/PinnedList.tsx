import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import {
  MAX_PAGES_PER_CALL,
  MAX_PINNED_URLS,
  addPinnedGroup,
  addPinnedUrls,
  appendPinnedUrls,
  fromPinnedEntries,
  movePinnedEntry,
  parsePinnedUrls,
  pinnedInfoFor,
  removePinnedUrl,
  renamePinnedGroup,
  stepPinnedEntry,
  ungroupPinnedEntry,
  type PinnedEntry,
  type PinnedInfo,
  type PinnedSpot,
  type PinnedUrls,
} from "@gogai/agent-core";

/**
 * 設定の「必ず読むページ」。1つの URL が、1行の札。札は、名前を付けた枠にまとめられる。
 *
 * - 上にあるものほど、紙面の上に出る（page-model.ts が、貼った順にセクションを並べる）。だから番号を出す。
 * - 枠に入れた札は、紙面で1つのセクションになる。枠は、まるごと1つの順位。
 * - 左の点々をつまんで、並べ替える。札は、枠の中へも外へも動かせる。点々にキーを合わせて、上下の矢印キーでも動く。
 * - 1度読んだページの札には、サイトの名前と、読み方の印（フィード、窓が開く）を出す。足したばかりの札は、URL だけ。
 * - ここで触っても、まだ下書き。保存は、ダイアログの「保存して作り直す」がやる。
 *
 * 並べ替えの計算は、agent-core の pinned-entries.ts にある。ここは、つまんだ場所を「どのすき間か」に直して渡すだけ。
 *
 * ブラウザの機能（chrome.*）には触らない。アイコンの場所は、呼ぶ側が iconFor で渡す。
 * そのおかげで、Chrome の外（harness/pinned-list.test.ts）でも描いて確かめられる。
 */

type IconFor = (pageUrl: string) => string;

/** RSS の一覧サイト。ここで URL をコピーして、「足す URL」の欄に貼る。 */
const FEED_DIRECTORY_URL = "https://tsumami.uziuzi.dev/";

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

/** 読み方の印。字と、指を置いたときの説明。 */
const KINDS = {
  feed: { label: "フィード", hint: "窓を開かずに、直接読む" },
  page: { label: "窓が開く", hint: "読んでいる間（15秒ほど）、このページの窓が前に出る" },
} as const;

const classes = (...names: Array<string | false>) => names.filter(Boolean).join(" ");

function Grip() {
  return (
    <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
      <circle cx="2" cy="2" r="1.5" />
      <circle cx="8" cy="2" r="1.5" />
      <circle cx="2" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="2" cy="14" r="1.5" />
      <circle cx="8" cy="14" r="1.5" />
    </svg>
  );
}

function Cross() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <path d="M3 3l8 8M11 3l-8 8" />
    </svg>
  );
}

export function PinnedList({
  entries,
  info,
  blockedSites,
  onChange,
  iconFor,
}: {
  /** いまの一覧。上から順に、札か枠。 */
  entries: PinnedEntry[];
  /** 前に作ったときに分かった、名前と読み方。まだ読んでいないページの分は、無い。 */
  info: PinnedInfo;
  /** いま書いてある「読まないサイト」。入っているページの札は、「読まない」と出す。 */
  blockedSites: string[];
  onChange: (next: PinnedEntry[]) => void;
  iconFor: IconFor;
}) {
  const [text, setText] = useState("");
  const [problems, setProblems] = useState<PinnedUrls["rejected"]>([]);
  /** 点々を押している札か枠。その間だけ、つまめる。どこを押してもつまめると、URL の字を選べなくなる。 */
  const [grabbed, setGrabbed] = useState<string | null>(null);
  /** つまんで動かしているもの。 */
  const [drag, setDrag] = useState<{ at: PinnedSpot; group: boolean } | null>(null);
  /** 落とすすき間。動かす前の一覧で数える（movePinnedEntry の to）。 */
  const [slot, setSlot] = useState<PinnedSpot | null>(null);
  /** 描き直したあとに、キーを合わせる相手。並べ替えると、キーが外れるため。 */
  const [focus, setFocus] = useState<{ key: string; part: "grip" | "name" } | null>(null);
  const grips = useRef(new Map<string, HTMLButtonElement>());
  const names = useRef(new Map<string, HTMLInputElement>());

  useEffect(() => {
    if (!focus) return;
    if (focus.part === "grip") grips.current.get(focus.key)?.focus();
    else names.current.get(focus.key)?.select();
    setFocus(null);
  }, [focus]);

  // 点々を押したまま、外で指を離すことがある。どこで離しても、つまめる印を下ろす。
  // つまんで動かし始めると、この合図は来ない。そのときは、動かし終わり（onDragEnd）か、落としたときに下ろす。
  useEffect(() => {
    if (grabbed === null) return;
    const release = () => setGrabbed(null);
    window.addEventListener("pointerup", release);
    return () => window.removeEventListener("pointerup", release);
  }, [grabbed]);

  const urls = fromPinnedEntries(entries).urls;
  const full = urls.length >= MAX_PINNED_URLS;

  // ---- 足す、消す ----

  const addLines = (lines: string[], keepText: boolean) => {
    const result = addPinnedUrls(urls, lines, blockedSites);
    onChange(appendPinnedUrls(entries, result.urls.slice(urls.length)));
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

  const addGroup = () => {
    const made = addPinnedGroup(entries);
    onChange(made.entries);
    setFocus({ key: made.id, part: "name" });
  };

  // ---- つまんで動かす ----

  const stopDrag = () => {
    setGrabbed(null);
    setDrag(null);
    setSlot(null);
  };

  /** 札の上。上半分なら札の前、下半分なら札の後ろ。 */
  const overRow = (event: DragEvent<HTMLElement>, at: PinnedSpot) => {
    if (!drag) return; // ほかの所からつまんできたもの（字、ファイル）は、受けない。
    if (drag.group && at.group !== undefined) return; // 枠は、枠の中には入らない。外側の枠（overGroup）が受ける。
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    setSlot({ ...at, index: at.index + (event.clientY < box.top + box.height / 2 ? 0 : 1) });
  };

  /** 枠の見出しの上（札を動かしているとき）。上半分なら枠の前、下半分なら枠の中の一番上。 */
  const overGroupHead = (event: DragEvent<HTMLElement>, index: number) => {
    if (!drag || drag.group) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    setSlot(event.clientY < box.top + box.height / 2 ? { index } : { group: index, index: 0 });
  };

  /** 枠の中の決まった場所（札を動かしているとき）。空の枠の中か、枠の下の端。 */
  const overGroupPart = (event: DragEvent<HTMLElement>, to: PinnedSpot) => {
    if (!drag || drag.group) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setSlot(to);
  };

  /** 枠の全体。枠を動かしているときは、ここが受ける。上半分なら枠の前、下半分なら枠の後ろ。 */
  const overGroup = (event: DragEvent<HTMLElement>, index: number) => {
    if (!drag) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    setSlot({ index: index + (event.clientY < box.top + box.height / 2 ? 0 : 1) });
  };

  const onDrop = (event: DragEvent<HTMLUListElement>) => {
    if (!drag || !slot) return;
    event.preventDefault();
    onChange(movePinnedEntry(entries, drag.at, slot));
    stopDrag();
  };

  /** 落とす場所の線を、どこに引くか。すき間の後ろにあるものの上に引く。一番後ろのすき間は、最後のものの下。 */
  const dropLine = (at: PinnedSpot, length: number) => {
    if (!drag || !slot || slot.group !== at.group) return "";
    if (slot.index === at.index) return "drop-before";
    return slot.index === length && at.index === length - 1 ? "drop-after" : "";
  };

  const onGripKey = (event: KeyboardEvent<HTMLButtonElement>, key: string, at: PinnedSpot) => {
    const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : null;
    if (direction === null) return;
    event.preventDefault();
    const stepped = stepPinnedEntry(entries, at, direction);
    if (!stepped) return;
    onChange(stepped.entries);
    setFocus({ key, part: "grip" });
  };

  const grip = (key: string, at: PinnedSpot, label: string) => (
    <button
      type="button"
      className="pin-grip"
      ref={(el) => {
        if (el) grips.current.set(key, el);
        else grips.current.delete(key);
      }}
      aria-label={`${label} を並べ替える。上下の矢印キーで動く`}
      title="つまんで動かす（上下の矢印キーでも動く）"
      onPointerDown={() => setGrabbed(key)}
      onKeyDown={(event) => onGripKey(event, key, at)}
    >
      <Grip />
    </button>
  );

  /** 札1枚。number は、外側の札の順位。枠の中の札には、順位が無い（枠が、まるごと1つの順位）。 */
  const row = (url: string, at: PinnedSpot, number: number | null, length: number) => {
    const key = `u:${url}`;
    const label = shortUrl(url);
    // 貼ったあとで「読まないサイト」に入れたページは、札を残したまま、読まないと出す。
    const problem = parsePinnedUrls([url], blockedSites).rejected[0]?.reason;
    // 名前と読み方は、1度読むまで分からない。分かっていなければ、今までどおり URL だけを出す。
    const known = pinnedInfoFor(info, url);
    return (
      <li
        key={key}
        className={classes("pin-row", grabbed === key && drag !== null && "dragging", dropLine(at, length))}
        draggable={grabbed === key}
        onDragStart={(event) => {
          event.stopPropagation();
          event.dataTransfer.effectAllowed = "move";
          setDrag({ at, group: false });
        }}
        onDragOver={(event) => overRow(event, at)}
        onDragEnd={stopDrag}
      >
        {grip(key, at, label)}
        <span className="pin-num">{number}</span>
        <img className="pin-icon" src={iconFor(siteHome(url))} alt="" />
        <span className="pin-body">
          {known && <span className="pin-name">{known.name}</span>}
          <span className={known ? "pin-url sub" : "pin-url"} title={url}>
            {label}
          </span>
          {problem && <span className="pin-problem">{problem}。読まない。</span>}
        </span>
        {/* 読まないページに「窓が開く」と出すと、うそになる。読むページにだけ出す。 */}
        {known && !problem && (
          <span className={`pin-kind ${known.kind}`} title={KINDS[known.kind].hint}>
            {KINDS[known.kind].label}
          </span>
        )}
        <button
          type="button"
          className="pin-remove"
          aria-label={`${label} を消す`}
          onClick={() => {
            onChange(removePinnedUrl(entries, at));
            setProblems([]);
          }}
        >
          <Cross />
        </button>
      </li>
    );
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
        上にあるものほど、紙面の上に出る。枠に入れたものは、紙面で1つのセクションになる。ページの URL でも、フィード（RSS、Atom）の
        URL でもよい。
      </p>

      {entries.length > 0 && (
        <ul
          className="pin-list"
          aria-labelledby="pinned-label"
          onDragOver={(event) => {
            // 札と札の間のすき間の上でも、落とせるようにする。場所は、最後に決まったすき間のまま。
            if (drag) event.preventDefault();
          }}
          onDrop={onDrop}
        >
          {entries.map((entry, index) => {
            if (entry.kind === "url") return row(entry.url, { index }, index + 1, entries.length);
            const title = entry.name.trim() || "名前の無い枠";
            return (
              <li
                key={entry.id}
                className={classes(
                  "pin-group",
                  grabbed === entry.id && drag !== null && "dragging",
                  dropLine({ index }, entries.length),
                )}
                draggable={grabbed === entry.id}
                onDragStart={(event) => {
                  if (event.target !== event.currentTarget) return; // 中の札をつまんだ合図は、ここでは受けない。
                  event.dataTransfer.effectAllowed = "move";
                  setDrag({ at: { index }, group: true });
                }}
                onDragOver={(event) => overGroup(event, index)}
                onDragEnd={stopDrag}
              >
                <div className="pin-group-head" onDragOver={(event) => overGroupHead(event, index)}>
                  {grip(entry.id, { index }, `枠「${title}」`)}
                  <span className="pin-num">{index + 1}</span>
                  <input
                    type="text"
                    className="pin-group-name"
                    ref={(el) => {
                      if (el) names.current.set(entry.id, el);
                      else names.current.delete(entry.id);
                    }}
                    value={entry.name}
                    onChange={(event) => onChange(renamePinnedGroup(entries, index, event.target.value))}
                    placeholder="枠の名前"
                    aria-label="枠の名前"
                  />
                  <span className="pin-group-count">
                    {entry.urls.length ? `${entry.urls.length}つを1つのセクションに` : "空"}
                  </span>
                  <button
                    type="button"
                    className="pin-remove"
                    aria-label={`枠「${title}」をほどく。中の札は残る`}
                    title="枠をほどく（中の札は残る）"
                    onClick={() => onChange(ungroupPinnedEntry(entries, index))}
                  >
                    <Cross />
                  </button>
                </div>
                <ul className="pin-group-rows">
                  {entry.urls.length ? (
                    entry.urls.map((url, i) => row(url, { group: index, index: i }, null, entry.urls.length))
                  ) : (
                    <li
                      className={classes("pin-group-empty", drag !== null && slot?.group === index && "drop-in")}
                      onDragOver={(event) => overGroupPart(event, { group: index, index: 0 })}
                    >
                      ここに札を入れる（札の点々をつまんで動かす）
                    </li>
                  )}
                </ul>
                {/* 枠の下の端。ここに落とすと、枠の外（すぐ後ろ）に出る。枠の一番下の札の下半分は、枠の中の最後。 */}
                <div className="pin-group-tail" onDragOver={(event) => overGroupPart(event, { index: index + 1 })} />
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
        <button type="button" onClick={addGroup}>
          枠を作る
        </button>
      </div>
      {/* 別のタブで開く。同じタブで開くと、保存していない札が消える。 */}
      <p className="pin-note">
        RSS はこちらから選べる：
        <a href={FEED_DIRECTORY_URL} target="_blank" rel="noopener noreferrer">
          tsumami（RSS の一覧サイト）
        </a>
        。URL をコピーして、上の欄に貼る。
      </p>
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
        <p>
          札の名前と、「フィード」「窓が開く」の印は、1度作ったあとに出る。足したばかりの札は、URL だけ。
        </p>
        <p>
          枠は、URL の単位でまとめる。記事の話題では分けない。枠に出る記事は、ふつうのセクションと同じ決まりで選ぶ（新しい記事が先）。
          空の枠は、保存するときに消える。
        </p>
      </details>
    </div>
  );
}
