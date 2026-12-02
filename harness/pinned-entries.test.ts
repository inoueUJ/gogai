import { describe, expect, test } from "bun:test";
import {
  DEFAULT_GROUP_NAME,
  addPinnedGroup,
  appendPinnedUrls,
  fromPinnedEntries,
  movePinnedEntry,
  removePinnedUrl,
  renamePinnedGroup,
  stepPinnedEntry,
  toPinnedEntries,
  ungroupPinnedEntry,
  type PinnedEntry,
} from "@gogai/agent-core";

const u = (name: string): PinnedEntry => ({ kind: "url", url: `https://${name}.test/` });
const g = (id: string, name: string, ...names: string[]): PinnedEntry => ({
  kind: "group",
  id,
  name,
  urls: names.map((n) => `https://${n}.test/`),
});
/** 一覧を、読みやすい字にする。札は名前、枠は「名前[中の札]」。 */
const show = (entries: PinnedEntry[]) =>
  entries
    .map((e) => (e.kind === "url" ? new URL(e.url).hostname.replace(".test", "") : `${e.name}[${e.urls.map((x) => new URL(x).hostname.replace(".test", "")).join(",")}]`))
    .join(" ");

// 上から、札 a、枠 X（b、c）、札 d、枠 Y（e）。
const LIST: PinnedEntry[] = [u("a"), g("g0", "X", "b", "c"), u("d"), g("g1", "Y", "e")];

describe("toPinnedEntries and fromPinnedEntries", () => {
  const urls = ["a", "b", "c", "d", "e"].map((n) => `https://${n}.test/`);
  const groups = [
    { name: "X", urls: ["https://b.test/", "https://c.test/"] },
    { name: "Y", urls: ["https://e.test/"] },
  ];

  test("the saved shape and the shape on screen go back and forth", () => {
    expect(show(toPinnedEntries(urls, groups))).toBe("a X[b,c] d Y[e]");
    expect(fromPinnedEntries(toPinnedEntries(urls, groups))).toEqual({ urls, groups });
  });

  test("with no groups saved, every URL is a row of its own", () => {
    expect(show(toPinnedEntries(urls, []))).toBe("a b c d e");
  });

  test("a group sits where its first page is, and gathers its pages even if they were saved apart", () => {
    const apart = [{ name: "X", urls: ["https://d.test/", "https://a.test/"] }];
    expect(show(toPinnedEntries(urls, apart))).toBe("X[a,d] b c e");
  });

  test("a page a group names but the list does not have is left out, and a group with no page left is not shown", () => {
    const stale = [
      { name: "X", urls: ["https://b.test/", "https://gone.test/"] },
      { name: "Z", urls: ["https://gone.test/"] },
    ];
    expect(show(toPinnedEntries(urls, stale))).toBe("a X[b] c d e");
  });

  test("a page named by two groups belongs to the first", () => {
    const twice = [
      { name: "X", urls: ["https://b.test/"] },
      { name: "Y", urls: ["https://b.test", "https://c.test/"] },
    ];
    expect(show(toPinnedEntries(urls, twice))).toBe("a X[b] Y[c] d e");
  });

  test("saving drops an empty group, and gives a nameless group the default name", () => {
    const saved = fromPinnedEntries([u("a"), g("g0", "  ", "b"), g("g1", "空の枠")]);
    expect(saved.urls).toEqual(["https://a.test/", "https://b.test/"]);
    expect(saved.groups).toEqual([{ name: DEFAULT_GROUP_NAME, urls: ["https://b.test/"] }]);
  });
});

describe("movePinnedEntry", () => {
  test("a row moves among the outer rows", () => {
    expect(show(movePinnedEntry(LIST, { index: 0 }, { index: 3 }))).toBe("X[b,c] d a Y[e]");
    expect(show(movePinnedEntry(LIST, { index: 2 }, { index: 0 }))).toBe("d a X[b,c] Y[e]");
    expect(show(movePinnedEntry(LIST, { index: 0 }, { index: 4 }))).toBe("X[b,c] d Y[e] a");
  });

  test("a row moves into a group, at the gap it was dropped on", () => {
    expect(show(movePinnedEntry(LIST, { index: 0 }, { group: 1, index: 1 }))).toBe("X[b,a,c] d Y[e]");
    expect(show(movePinnedEntry(LIST, { index: 2 }, { group: 1, index: 2 }))).toBe("a X[b,c,d] Y[e]");
    expect(show(movePinnedEntry(LIST, { index: 2 }, { group: 3, index: 0 }))).toBe("a X[b,c] Y[d,e]");
  });

  test("a row moves out of a group, and from one group to another", () => {
    expect(show(movePinnedEntry(LIST, { group: 1, index: 0 }, { index: 0 }))).toBe("b a X[c] d Y[e]");
    expect(show(movePinnedEntry(LIST, { group: 1, index: 1 }, { index: 2 }))).toBe("a X[b] c d Y[e]");
    expect(show(movePinnedEntry(LIST, { group: 1, index: 0 }, { group: 3, index: 1 }))).toBe("a X[c] d Y[e,b]");
  });

  test("a row moves within its group", () => {
    expect(show(movePinnedEntry(LIST, { group: 1, index: 0 }, { group: 1, index: 2 }))).toBe("a X[c,b] d Y[e]");
    expect(show(movePinnedEntry(LIST, { group: 1, index: 1 }, { group: 1, index: 0 }))).toBe("a X[c,b] d Y[e]");
  });

  test("taking the last row out leaves the group empty, not gone", () => {
    expect(show(movePinnedEntry(LIST, { group: 3, index: 0 }, { index: 0 }))).toBe("e a X[b,c] d Y[]");
  });

  test("a group moves whole, among the outer rows only", () => {
    expect(show(movePinnedEntry(LIST, { index: 1 }, { index: 4 }))).toBe("a d Y[e] X[b,c]");
    expect(show(movePinnedEntry(LIST, { index: 3 }, { index: 0 }))).toBe("Y[e] a X[b,c] d");
    expect(movePinnedEntry(LIST, { index: 1 }, { group: 3, index: 0 })).toBe(LIST);
  });

  test("dropping something where it already is changes nothing", () => {
    expect(show(movePinnedEntry(LIST, { index: 2 }, { index: 2 }))).toBe(show(LIST));
    expect(show(movePinnedEntry(LIST, { index: 2 }, { index: 3 }))).toBe(show(LIST));
  });

  test("a place that does not exist changes nothing", () => {
    expect(movePinnedEntry(LIST, { index: 9 }, { index: 0 })).toBe(LIST);
    expect(movePinnedEntry(LIST, { index: 0 }, { index: 5 })).toBe(LIST);
    expect(movePinnedEntry(LIST, { index: 0 }, { group: 2, index: 0 })).toBe(LIST); // 2番目は枠ではない
    expect(movePinnedEntry(LIST, { index: 0 }, { group: 1, index: 3 })).toBe(LIST);
    expect(movePinnedEntry(LIST, { group: 1, index: 5 }, { index: 0 })).toBe(LIST);
  });

  test("does not change the list it was given", () => {
    movePinnedEntry(LIST, { index: 0 }, { group: 1, index: 1 });
    expect(show(LIST)).toBe("a X[b,c] d Y[e]");
  });
});

describe("stepPinnedEntry", () => {
  const step = (from: Parameters<typeof stepPinnedEntry>[1], direction: -1 | 1) => {
    const stepped = stepPinnedEntry(LIST, from, direction);
    return stepped ? [show(stepped.entries), stepped.at] : null;
  };

  test("a row next to a group steps into it instead of jumping over", () => {
    expect(step({ index: 0 }, 1)).toEqual(["X[a,b,c] d Y[e]", { group: 0, index: 0 }]);
    expect(step({ index: 2 }, -1)).toEqual(["a X[b,c,d] Y[e]", { group: 1, index: 2 }]);
  });

  test("a row inside a group steps past its neighbour", () => {
    expect(step({ group: 1, index: 0 }, 1)).toEqual(["a X[c,b] d Y[e]", { group: 1, index: 1 }]);
    expect(step({ group: 1, index: 1 }, -1)).toEqual(["a X[c,b] d Y[e]", { group: 1, index: 0 }]);
  });

  test("a row at the edge of a group steps out of it", () => {
    expect(step({ group: 1, index: 0 }, -1)).toEqual(["a b X[c] d Y[e]", { index: 1 }]);
    expect(step({ group: 1, index: 1 }, 1)).toEqual(["a X[b] c d Y[e]", { index: 2 }]);
  });

  test("a group steps over its neighbour whole", () => {
    expect(step({ index: 1 }, 1)).toEqual(["a d X[b,c] Y[e]", { index: 2 }]);
    expect(step({ index: 3 }, -1)).toEqual(["a X[b,c] Y[e] d", { index: 2 }]);
  });

  test("two outer rows swap", () => {
    const rows = [u("a"), u("b"), u("c")];
    const stepped = stepPinnedEntry(rows, { index: 0 }, 1)!;
    expect([show(stepped.entries), stepped.at]).toEqual(["b a c", { index: 1 }]);
  });

  test("nothing steps off the end of the list", () => {
    expect(step({ index: 0 }, -1)).toBeNull();
    expect(stepPinnedEntry([u("a"), u("b")], { index: 1 }, 1)).toBeNull();
    expect(step({ group: 1, index: 7 }, 1)).toBeNull();
  });

  test("the last row of the last group can still step out below it", () => {
    expect(step({ group: 3, index: 0 }, 1)).toEqual(["a X[b,c] d Y[] e", { index: 4 }]);
  });
});

describe("the small edits", () => {
  test("appendPinnedUrls adds rows at the bottom", () => {
    expect(show(appendPinnedUrls(LIST, ["https://z.test/"]))).toBe("a X[b,c] d Y[e] z");
  });

  test("addPinnedGroup adds an empty group at the bottom, with an id no other group has", () => {
    const made = addPinnedGroup(LIST);
    expect(show(made.entries)).toBe(`a X[b,c] d Y[e] ${DEFAULT_GROUP_NAME}[]`);
    expect(["g0", "g1"]).not.toContain(made.id);
    // 途中の枠をほどいたあとでも、残っている枠と重ならない。
    expect(addPinnedGroup([g("g1", "Y")]).id).not.toBe("g1");
  });

  test("renamePinnedGroup changes only that group's name", () => {
    expect(show(renamePinnedGroup(LIST, 1, "新しい名前"))).toBe("a 新しい名前[b,c] d Y[e]");
    expect(show(renamePinnedGroup(LIST, 0, "札は変わらない"))).toBe(show(LIST));
  });

  test("ungroupPinnedEntry keeps the rows, in order, where the group was", () => {
    expect(show(ungroupPinnedEntry(LIST, 1))).toBe("a b c d Y[e]");
    expect(show(ungroupPinnedEntry(LIST, 0))).toBe(show(LIST));
  });

  test("removePinnedUrl removes one row, outside or inside a group, and never a group", () => {
    expect(show(removePinnedUrl(LIST, { index: 0 }))).toBe("X[b,c] d Y[e]");
    expect(show(removePinnedUrl(LIST, { group: 1, index: 0 }))).toBe("a X[c] d Y[e]");
    expect(show(removePinnedUrl(LIST, { index: 1 }))).toBe(show(LIST));
  });
});
