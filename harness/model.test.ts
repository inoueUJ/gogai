import { describe, expect, test } from "bun:test";

import { DEFAULT_MODEL, MODEL_CHOICES, readModel } from "@gogai/agent-core";

describe("readModel", () => {
  test("a model that can still be chosen is kept", () => {
    for (const { id } of MODEL_CHOICES) expect(readModel(id)).toBe(id);
  });

  test("a replaced model moves to the newer one of the same kind", () => {
    expect(readModel("claude-sonnet-5-5")).toBe("claude-sonnet-5-6");
    expect(readModel("claude-opus-5-5")).toBe("claude-opus-5-6");
  });

  test("nothing saved, or an unknown model, falls back to the default", () => {
    for (const saved of [undefined, null, "", "claude-unknown", 5]) expect(readModel(saved)).toBe(DEFAULT_MODEL);
  });
});
