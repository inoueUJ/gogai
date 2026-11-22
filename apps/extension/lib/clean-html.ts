import sanitizeHtml from "sanitize-html";

/**
 * Keep content and links; drop scripts, styles, attributes and empty wrappers.
 *
 * Lives apart from scraper.ts, which needs chrome.*, so it can be tested outside
 * Chrome (harness/clean-html.test.ts).
 */
export function cleanHtmlForLLM(html: string): string {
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
    // Remove empty tags
    exclusiveFilter: (frame) => {
      return !frame.text.trim() && !frame.tag.match(/^(img|br|hr)$/);
    },
  });
}
