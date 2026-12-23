import { useState } from "react";
import type { PageEntry, PageModel, QuizEntry } from "@gogai/agent-core";

/**
 * 紙面を描く。決めた形（docs/page-design.md）のとおりに、上から「今日の3本」、サイトごと（か、枠ごと）のセクション、クイズ。
 *
 * 描くのは、号外が組み立てて保存したデータだけ（agent-core の page-model.ts）。AI が書いたコードは動かさない。
 * だから表示用の sandbox が要らない。字は React が字として出すので、ページに仕込まれたタグも、ただの字になる。
 *
 * ブラウザの機能（chrome.*）には触らない。サイトのアイコンの場所は、呼ぶ側が iconFor で渡す。
 * そのおかげで、Chrome の外（harness/paper.test.tsx）でも描いて確かめられる。
 */

type IconFor = (pageUrl: string) => string;

/** 押せるリンクにするのは、http と https だけ。 */
const isWebUrl = (url: string) => /^https?:\/\//i.test(url);

/** サイトの一番上。アイコンを借りる先。 */
const siteHome = (site: string) => `https://${site}/`;

/**
 * 記事の横の小さな絵。記事の絵か、投稿した人の顔（丸く）。無いか、読めなければ、そのサイトのアイコン。
 * 絵は、見るときに相手のサイトから読む。送り元（referrer）は付けない。
 */
function Thumb({ entry, iconFor }: { entry: PageEntry; iconFor: IconFor }) {
  const [broken, setBroken] = useState(false);
  if (entry.image?.startsWith("https://") && !broken) {
    return (
      <img
        className={entry.person ? "thumb person" : "thumb"}
        src={entry.image}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return <img className="thumb icon" src={iconFor(entry.url)} alt="" />;
}

/**
 * 記事の日付を、短く出す（12月4日）。紙面を作った年と違う年の記事は、年も出す（2025年12月4日）。
 * 日の境目は、見る人の時計で数える。読めない日時は、空。
 */
export function entryDate(iso: string, builtAt: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === new Date(builtAt).getFullYear() ? day : `${date.getFullYear()}年${day}`;
}

function Entry({
  entry,
  iconFor,
  withSite,
  builtAt,
}: {
  entry: PageEntry;
  iconFor: IconFor;
  withSite?: boolean;
  builtAt: string;
}) {
  // 出どころを示す小さな字。今日の3本と、枠のセクションでは、どのサイトから来たか。投稿では、誰が言ったか。
  const meta = [withSite ? entry.siteName : "", entry.who ?? ""].filter(Boolean).join(" ・ ");
  // 日付は、分かる記事には、いつも出す。棚では、絵の横の同じ場所に、どの記事も同じ字が並ぶ。
  const when = entry.date ? entryDate(entry.date, builtAt) : "";
  // 前の日までに載せた記事と、古い記事（past）は、新しい記事が足りない席を埋めている。薄くする。折りたたまない。
  return (
    <li className={entry.past ? "entry past" : "entry"}>
      <Thumb entry={entry} iconFor={iconFor} />
      <div className="entry-body">
        {/* 棚では、見出しは3行まで。切れた続きは、マウスを乗せると出る（title）。 */}
        {isWebUrl(entry.url) ? (
          <a className="headline" href={entry.url} title={entry.headline}>
            {entry.headline}
          </a>
        ) : (
          <span className="headline" title={entry.headline}>
            {entry.headline}
          </span>
        )}
        {(meta || when) && (
          <div className="entry-meta">
            {meta && <span>{meta}</span>}
            {when && <time dateTime={entry.date}>{when}</time>}
          </div>
        )}
      </div>
    </li>
  );
}

/** 問いと、押すと開く答え。答えは作るときに書いてあるので、押しても待たない。 */
function Quiz({ quiz, iconFor }: { quiz: QuizEntry; iconFor: IconFor }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="quiz-item">
      <div className="entry-meta source">
        <img className="source-icon" src={iconFor(siteHome(quiz.site))} alt="" />
        {quiz.siteName}
      </div>
      <p className="quiz-q">{quiz.question}</p>
      <button type="button" className="box-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "答えを閉じる" : "答えを見る"}
      </button>
      {open && (
        <p className="quiz-a">
          {quiz.answer} {isWebUrl(quiz.url) && <a href={quiz.url}>記事へ</a>}
        </p>
      )}
    </li>
  );
}

export function Paper({ page, iconFor }: { page: PageModel; iconFor: IconFor }) {
  return (
    <div className="paper">
      {/* 選べる記事が1本も無い日も、この段は残す。消すと、下の棚が全部、上に動く。 */}
      <section className="paper-top" aria-labelledby="paper-top">
        <h2 id="paper-top">今日の{page.top.length || 3}本</h2>
        <ol>
          {page.top.map((entry) => (
            <Entry key={entry.url} entry={entry} iconFor={iconFor} withSite builtAt={page.builtAt} />
          ))}
          {page.top.length === 0 && <li className="paper-none">今日は、選べる新しい記事がありませんでした。</li>}
        </ol>
      </section>

      <div className="paper-cols">
        {page.sections.map((section) => (
          <section key={section.site} className="paper-sec" aria-label={section.name}>
            <h3>
              {section.sites ? (
                // 枠のセクション。サイトが1つではないので、載せた記事のサイトのアイコンを並べる。
                <span className="source-icons">
                  {section.sites.map((site) => (
                    <img key={site} className="source-icon" src={iconFor(siteHome(site))} alt="" />
                  ))}
                </span>
              ) : (
                <img className="source-icon" src={iconFor(siteHome(section.site))} alt="" />
              )}
              {section.name}
            </h3>
            <ul>
              {section.items.map((entry) => (
                // 枠の中は、いくつかのサイトの記事が混ざる。どのサイトの記事かを、小さな字で出す。
                <Entry
                  key={entry.url}
                  entry={entry}
                  iconFor={iconFor}
                  withSite={Boolean(section.sites)}
                  builtAt={page.builtAt}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>

      {page.quiz.length > 0 && (
        <section className="paper-quiz" aria-labelledby="paper-quiz">
          <h2 id="paper-quiz">クイズ</h2>
          <ol>
            {page.quiz.map((quiz) => (
              <Quiz key={`${quiz.site} ${quiz.url}`} quiz={quiz} iconFor={iconFor} />
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
