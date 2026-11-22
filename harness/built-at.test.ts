import { describe, expect, test } from "bun:test";
import { describeBuiltAt } from "../apps/extension/lib/built-at";

/** A local-time Date in November 2026. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute);

describe("describeBuiltAt", () => {
  test("same day shows 今日 and the time", () => {
    expect(describeBuiltAt(at(17, 6, 2).toISOString(), at(17, 9))).toBe("今日 6:02 に作成");
  });

  test("the day before shows 昨日, even when less than 24 hours passed", () => {
    expect(describeBuiltAt(at(16, 21, 40).toISOString(), at(17, 1))).toBe("昨日 21:40 に作成");
  });

  test("older pages show the date only", () => {
    expect(describeBuiltAt(at(14, 6, 2).toISOString(), at(17, 9))).toBe("11月14日に作成");
  });

  test("a broken timestamp shows nothing", () => {
    expect(describeBuiltAt("not a date", at(17, 9))).toBe("");
  });
});
