/**
 * Injected on demand by lib/scraper.ts (never auto-registered). Scrolls the page
 * to trigger lazy-loaded content, then returns its title and body HTML.
 *
 * A feed that keeps only the posts near the viewport in the page (long social
 * timelines) has thrown most of them away again by the time the scroll
 * ends. So posts are also collected on the way down, and the ones the page no
 * longer holds are added to what is returned.
 */
export default defineContentScript({
  registration: "runtime",
  main() {
    // The scraper window is brought to the front while it reads a pinned page that
    // is not a feed (lib/read-pages.ts), and then it gets the keyboard. Someone typing in
    // another window at the moment it comes forward is suddenly typing into this
    // page: a logged-in site, where a single key can like or repost. Nobody is
    // meant to use this page, so from here on it takes no keys and no clicks.
    // The scrolling below is done from code and is not affected.
    //
    // This is a mitigation, not a wall: a handler the page put on `window` in the
    // capture phase before this script arrived still runs first, and the browser's
    // own shortcuts (close tab, new tab) are not the page's to refuse.
    const SHIELDED = [
      "keydown", "keypress", "keyup", "beforeinput", "paste", "drop",
      "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "submit",
    ];
    for (const type of SHIELDED) {
      window.addEventListener(
        type,
        (event) => {
          event.stopImmediatePropagation();
          event.preventDefault();
        },
        true,
      );
    }

    // Scrolling only nudges lazy content into view, so it gets a fixed budget.
    // Timers in a background tab are heavily throttled, and on a long page an
    // unbounded walk can take minutes.
    const SCROLL_BUDGET_MS = 5000;
    // A ceiling on what one page can add, whatever the budget allows.
    const MAX_POSTS = 200;

    /** Posts seen at any point of the scroll, in the order they were met. */
    const seen = new Map<string, { html: string; post: Element; byLink: boolean }>();

    /** A post in a feed is an <article>; one nested in another belongs to the outer one. */
    const posts = () =>
      [...document.querySelectorAll("article")].filter((el) => !el.parentElement?.closest("article"));

    /** The link to the post itself, which feeds hang on the timestamp. It names a post exactly. */
    const linkOf = (post: Element) =>
      post.querySelector("a[href] time")?.closest("a")?.getAttribute("href") ?? null;

    /** What tells one post from another: that link, or without one, the opening of its text. */
    const keyOf = (post: Element): string => linkOf(post) ?? (post.textContent ?? "").trim().slice(0, 200);

    const collect = () => {
      for (const post of posts()) {
        const key = keyOf(post);
        if (!key) continue;
        // Keep the latest copy: a post can gain text after it first appears.
        if (seen.has(key) || seen.size < MAX_POSTS) {
          seen.set(key, { html: post.outerHTML, post, byLink: linkOf(post) !== null });
        }
      }
    };

    // Function to scroll the page
    const scrollPage = async () => {
      const deadline = Date.now() + SCROLL_BUDGET_MS;
      // Read the height each time: a feed grows as it is scrolled.
      const scrollHeight = () => document.documentElement.scrollHeight;
      // A tab that has never been shown can report a zero-height viewport, and a
      // zero step would never advance.
      const viewportHeight = window.innerHeight || 800;
      const scrollDistance = viewportHeight * 0.8; // Scroll 80% of viewport height each time
      let currentPosition = 0;

      collect();

      // Scroll down the page in increments
      while (currentPosition < scrollHeight() && Date.now() < deadline) {
        window.scrollTo(0, currentPosition);
        currentPosition += scrollDistance;

        // Wait for content to load (adjust delay as needed)
        await new Promise((resolve) => setTimeout(resolve, 500));
        collect();
      }

      // Scroll to the very bottom
      window.scrollTo(0, scrollHeight());
      await new Promise((resolve) => setTimeout(resolve, 500));
      collect();

      // Back to the top
      window.scrollTo(0, 0);
      await new Promise((resolve) => setTimeout(resolve, 200));
    };

    const convertPageToHTML = async () => {
      // Scroll the page first to trigger lazy-loaded content
      await scrollPage();

      // Posts the page showed on the way down and has dropped since. On a page
      // that keeps everything it loads, there are none, and the result is the
      // body as it stands.
      // A post known only by its text counts as dropped only once its element has
      // left the page: text that changed in place (a counter, a late paragraph)
      // is the same post, still there, and must not be returned twice.
      const present = new Set(posts().map(keyOf));
      const dropped = [...seen]
        .filter(([key, { post, byLink }]) => !present.has(key) && (byLink || !post.isConnected))
        .map(([, { html }]) => html);

      // Return raw HTML and title after scrolling
      return {
        url: location.href,
        title: document.title,
        html: document.body.innerHTML + (dropped.length ? `<div>${dropped.join("")}</div>` : ""),
      };
    };

    // executeScript resolves with this value
    return convertPageToHTML();
  },
});
