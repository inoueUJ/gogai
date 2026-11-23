import sanitizeHtml from "sanitize-html";

/** ページの場所を基準に、絶対の URL に直す。直せなければ、そのまま。 */
function absolute(value: string | undefined, base: string | undefined): string | undefined {
  if (!value || !base) return value;
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}

/**
 * Keep content and links; drop scripts, styles, attributes and empty wrappers.
 *
 * baseUrl を渡すと、リンクと画像の場所を絶対の URL に直す。エージェントは紙面に載せる記事の URL を
 * このまま写し、号外はそれを、ここから抜き出した記事（lib/page-items.ts）と突き合わせる。
 *
 * Lives apart from scraper.ts, which needs chrome.*, so it can be tested outside
 * Chrome (harness/clean-html.test.ts).
 */
export function cleanHtmlForLLM(html: string, baseUrl?: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      // Text content
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "a",
      "em",
      "strong",
      "b",
      "i",
      "blockquote",
      "code",
      "pre",
      // Lists
      "ul",
      "ol",
      "li",
      // Tables
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      // Media
      "img",
      "figure",
      "figcaption",
      // Structure
      "div",
      "span",
      "br",
      "hr",
      // Posts in a feed. Without <article> nothing marks where one post ends and
      // the next begins, so a name can be read against the wrong text. Without
      // <time datetime> only "3h" survives, and the model cannot tell today's
      // post from last week's.
      "article",
      "time",
    ],
    allowedAttributes: {
      a: ["href", "title"],
      img: ["src", "alt", "title", "width", "height"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
      time: ["datetime"],
    },
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: attribs.href ? { ...attribs, href: absolute(attribs.href, baseUrl)! } : attribs,
      }),
      img: (tagName, attribs) => ({
        tagName,
        attribs: attribs.src ? { ...attribs, src: absolute(attribs.src, baseUrl)! } : attribs,
      }),
    },
    // Remove empty tags
    exclusiveFilter: (frame) => {
      return !frame.text.trim() && !frame.tag.match(/^(img|br|hr)$/);
    },
  });
}
