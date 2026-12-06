import { describe, expect, it } from "vitest";
import { loadJsonc, quote, withoutTokens } from "../../src/core/util.js";

describe("設定ファイルの読み込み", () => {
  it("コメントと末尾のカンマ、BOM を許す", () => {
    const v = loadJsonc('﻿{\n // 説明\n "a": "http://x/y", /* 囲み */ "b": [1, 2,],\n}');
    expect(v).toEqual({ a: "http://x/y", b: [1, 2] });
  });
  it("壊れた JSON は日本語の理由", () => {
    expect(() => loadJsonc("{ a: }")).toThrow(/JSON として読み込み不可/);
  });
  it("トークンを残さない", () => {
    expect(withoutTokens({ url: "u", token: "t", list: [{ token: "x", y: 1 }] })).toEqual({ url: "u", list: [{ y: 1 }] });
  });
});

describe("WHERE の文字", () => {
  it("引用符を重ねる", () => expect(quote("O'Neil")).toBe("'O''Neil'"));
});
