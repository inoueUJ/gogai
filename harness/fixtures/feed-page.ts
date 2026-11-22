/**
 * 確かめ用の、にせのタイムライン。中身は作りもの。
 *
 * X のような長いタイムラインは、見えている近くの投稿だけをページに持ち、送ると入れ替える。
 * FEED_PAGE はそれをまねる。投稿は全部で FEED_POSTS 件あるが、ページの中にあるのは、いつも数件だけ。
 * PLAIN_PAGE は、ふつうのページ。読み込んだものを全部持ったままにする。
 * 最後の記事には、投稿を指すリンクが無く、先頭の字がその場で変わり続ける（見られた回数など）。
 * 字が変わっても同じ記事なので、2回返してはいけない。
 */
export const PLAIN_ARTICLES = 4;
export const FEED_POSTS = 60;

export const FEED_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>確かめ用のタイムライン</title>
<body style="margin:0">
<div id="feed" style="position:relative"></div>
<script>
  const N = ${FEED_POSTS}, H = 200, feed = document.getElementById("feed");
  feed.style.height = N * H + "px";
  function render() {
    const first = Math.max(0, Math.floor(scrollY / H) - 2);
    const last = Math.min(N - 1, Math.ceil((scrollY + (innerHeight || 800)) / H) + 2);
    feed.innerHTML = "";
    for (let i = first; i <= last; i++) {
      const post = document.createElement("article");
      post.style.cssText = "position:absolute;left:0;right:0;top:" + i * H + "px;height:" + H + "px";
      post.innerHTML =
        '<a href="/person' + (i % 7) + '"><span>確かめ用の人 ' + (i % 7) + '</span></a> ' +
        '<a href="/person' + (i % 7) + '/status/' + (1000 + i) + '"><time datetime="2026-11-16T10:00:00.000Z">' + i + 'h</time></a>' +
        '<div>確かめ用の投稿 ' + i + '</div>';
      feed.appendChild(post);
    }
  }
  addEventListener("scroll", render);
  render();
</script>
</body>`;

export const PLAIN_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>確かめ用の、ふつうのページ</title>
<body style="margin:0">
${[1, 2, 3]
  .map(
    (i) =>
      `<article style="height:900px"><a href="/posts/${i}"><time datetime="2026-11-16T10:00:00.000Z">11月16日</time></a><h2>確かめ用の記事 ${i}</h2></article>`,
  )
  .join("\n")}
<article style="height:900px"><p id="views">0 回見られた</p><h2>確かめ用の、字が変わる記事</h2></article>
<script>
  let views = 0;
  setInterval(() => { document.getElementById("views").textContent = ++views + " 回見られた"; }, 100);
</script>
</body>`;

/**
 * 打てる、押せるページ。届いたキーと、押されたボタンを書き留める。
 * 取るためのスクリプトが入ったあとは、何も届かないことを確かめるのに使う。
 */
export const KEYS_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>確かめ用の、打てるページ</title>
<body style="margin:0;height:3000px">
<button id="like" style="position:fixed;left:20px;top:20px;width:200px;height:60px">いいね</button>
<script>
  window.__got = [];
  document.addEventListener("keydown", (e) => window.__got.push("key:" + e.key));
  document.getElementById("like").addEventListener("click", () => window.__got.push("click"));
</script>
</body>`;
