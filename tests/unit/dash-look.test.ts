// ダッシュボードの見た目（文字の大きさ・色・枠）: 決めた値の読み書き、背景に合わせた色、テンプレート。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PALETTES, PRESETS, STANDARD, boardShown, isDarkColor, lookOf, paletteColors, panelShown, plainBody, presetOf, readable, textVars, tokensOf, withPreset } from "../../src/dash/look";
import { contrast, inkOver } from "../../src/map/colors";
import { layoutValue, newLayout, panelOf, parseLayout } from "../../src/dash/model";

const CSS = readFileSync(join(__dirname, "..", "..", "src", "styles.css"), "utf8");
/** styles.css の、その見出しのかたまりの色の変数。 */
function cssTokens(head: string): Record<string, string> {
  const at = CSS.indexOf(head);
  expect(at).toBeGreaterThan(-1);
  const body = CSS.slice(CSS.indexOf("{", at) + 1).split("}")[0];
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]).filter(([k]) => k !== "--radius"));
}

describe("塗った色の上の字", () => {
  it("どの配色でも読める（標準は 緑・黄・桃 だけ濃い字）", () => {
    for (const p of PALETTES) {
      for (const list of [p.light, p.dark]) for (const c of list.split(" ")) expect(contrast(inkOver(c), c), `${p.id} ${c}`).toBeGreaterThanOrEqual(2.8);
    }
    expect(PALETTES[0].light.split(" ").map((c) => inkOver(c) === "#ffffff")).toEqual([true, true, false, false, false, true, true, true]);
  });
});

describe("標準の色", () => {
  it("styles.css と同じ（明るい・暗いの 2 か所）", () => {
    expect(cssTokens("\n:root {")).toEqual(STANDARD.light);
    expect(cssTokens(":root:not(.light) {\n    color-scheme")).toEqual(STANDARD.dark);
    expect(cssTokens("\n:root.dark {")).toEqual(STANDARD.dark);
  });

  it("何も決めなければ標準のまま（変数も当てない）", () => {
    for (const dark of [false, true]) {
      expect(boardShown(undefined, dark)).toEqual({ dark, tokens: null });
      const s = panelShown(undefined, undefined, dark);
      expect(s).toMatchObject({ own: false, dark, text: 1, head: 1, title: "", header: true, frame: true, round: 8 });
      expect(s.tokens).toEqual(STANDARD[dark ? "dark" : "light"]);
      expect(boardShown({ text: 150, frame: false }, dark).tokens).toBeNull();
    }
  });
});

describe("読み書き", () => {
  it("読めない値は落とし、範囲に収める。全体では標準と同じ値を残さない", () => {
    expect(lookOf({ text: 20, head: 999, round: -3, bg: "#ABCDEF", ink: "red", line: 3, chart: "rainbow", header: false, frame: "no", page: "#000000" })).toEqual({ text: 60, head: 250, round: 0, bg: "#abcdef", header: false });
    expect(lookOf({ text: 100, head: 100, round: 8, chart: "standard", header: true, page: "#000000", accent: "#ff0000" }, true)).toEqual({ page: "#000000", accent: "#ff0000" });
    // パネルは、全体を変えたときに「このパネルだけ標準」にできる
    expect(lookOf({ text: 100, chart: "standard", header: true, frame: true })).toEqual({ text: 100, chart: "standard", header: true, frame: true });
    for (const x of [null, undefined, 3, "x", [], {}, { text: "big" }]) expect(lookOf(x)).toBeUndefined();
  });

  it("保存の形に残り、読み直すと同じ。標準では項目を書かない", () => {
    const p = panelOf({ id: "a", kind: "text", x: 0, y: 0, w: 3, h: 3, look: { bg: "#123456", text: 120 } }, 0)!;
    const l = { ...newLayout(), panels: [p], look: { page: "#0c1a30", head: 130 } };
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))));
    expect(back.look).toEqual({ page: "#0c1a30", head: 130 });
    expect(back.panels[0].look).toEqual({ bg: "#123456", text: 120 });
    const plain = layoutValue({ ...newLayout(), panels: [panelOf({ id: "a", kind: "text", x: 0, y: 0, w: 3, h: 3 }, 0)!] });
    expect("look" in plain).toBe(false);
    expect("look" in (plain.panels as object[])[0]).toBe(false);
  });
});

describe("背景に合わせた色", () => {
  // 明るさ・色みの違う背景（6 段ずつ）
  const steps = [0, 51, 102, 153, 204, 255];
  const hex = (v: number) => v.toString(16).padStart(2, "0");
  const backs = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${hex(r)}${hex(g)}${hex(b)}`)));

  it("どの背景でも、文字と薄い字が読める（4.5 以上）・注意などの色とグラフの色が沈まない", () => {
    for (const bg of backs) {
      expect(contrast(readable(bg), bg), bg).toBeGreaterThanOrEqual(4.5);
      const s = panelShown(undefined, { bg }, false);
      expect(s.dark, bg).toBe(isDarkColor(bg));
      for (const k of ["--foreground", "--muted-foreground"]) expect(contrast(s.tokens[k], bg), `${bg} ${k}`).toBeGreaterThanOrEqual(4.5);
      for (const k of ["--destructive", "--warning", "--success", "--primary"]) expect(contrast(s.tokens[k], bg), `${bg} ${k}`).toBeGreaterThanOrEqual(3);
      for (let i = 1; i <= 8; i++) expect(contrast(s.tokens[`--s${i}`], bg), `${bg} s${i}`).toBeGreaterThanOrEqual(2);
    }
  });

  it("背景だけを決めたパネルは、全体の文字・枠線・題の色を引き継がない（読めなくなるため）", () => {
    const board = { bg: "#0d0d0d", ink: "#ffffff", line: "#8c8c8c", title: "#ffff00" };
    const s = panelShown(board, { bg: "#ffffff" }, true);
    expect(s).toMatchObject({ own: true, dark: false, title: "" });
    expect(s.tokens["--foreground"]).toBe(STANDARD.light["--foreground"]);
    expect(s.tokens["--border"]).not.toBe("#8c8c8c");
    // 決めた所はそのまま使う
    expect(panelShown(board, { bg: "#ffffff", ink: "#aa0000", title: "#00aa00" }, true)).toMatchObject({ title: "#00aa00", tokens: { "--foreground": "#aa0000" } });
    // 全体は残りのパネルに
    expect(panelShown(board, undefined, false)).toMatchObject({ dark: true, title: "#ffff00", tokens: { "--border": "#8c8c8c", "--card": "#0d0d0d" } });
  });

  it("画面の背景で明暗が決まる。決めなければ「明るさ」のまま", () => {
    expect(boardShown({ page: "#0c1a30" }, false).dark).toBe(true);
    expect(boardShown({ page: "#f4eee2" }, true).dark).toBe(false);
    expect(boardShown({ accent: "#ff0000" }, true)).toMatchObject({ dark: true, tokens: { "--primary": "#ff0000", "--background": STANDARD.dark["--background"] } });
    // 画面だけ暗くして、パネルは標準のまま（明るいパネルにはしない: 画面と同じ明暗の標準）
    expect(panelShown({ page: "#0c1a30" }, undefined, false).dark).toBe(true);
  });

  it("色の組の名前は、色が変わったときだけ変わる", () => {
    const k = (b?: object, p?: object) => panelShown(b, p, false).key;
    expect(k({ text: 150 }, { frame: false })).toBe(k());
    expect(k({ chart: "deep" })).not.toBe(k());
    expect(k(undefined, { bg: "#eeeeee" })).not.toBe(k());
  });
});

describe("テンプレート・配色", () => {
  it("テンプレートはどれも読める。文字の大きさ・枠は残す。標準で消える", () => {
    for (const x of PRESETS) {
      for (const dark of [false, true]) {
        const s = panelShown(x.look, undefined, dark);
        const b = boardShown(x.look, dark);
        const page = b.tokens ?? STANDARD[dark ? "dark" : "light"];
        expect(contrast(s.tokens["--foreground"], s.tokens["--card"])).toBeGreaterThanOrEqual(7);
        expect(contrast(s.tokens["--muted-foreground"], s.tokens["--card"])).toBeGreaterThanOrEqual(4.5);
        expect(contrast(page["--foreground"], page["--background"])).toBeGreaterThanOrEqual(7);
        expect(contrast(page["--primary-foreground"], page["--primary"])).toBeGreaterThanOrEqual(3.5);
        expect(b.dark).toBe(s.dark);
      }
      const on = withPreset({ text: 130, frame: false, bg: "#ff0000" }, x.id);
      expect(on).toMatchObject({ text: 130, frame: false });
      expect(presetOf(on)).toBe(x.id);
    }
    expect(withPreset({ bg: "#ff0000", accent: "#00ff00" }, "standard")).toBeUndefined();
    expect(presetOf({ bg: "#ff0000" })).toBe("");
  });

  it("配色は 8 色ずつ。標準は styles.css の --s1〜--s8", () => {
    for (const p of PALETTES) for (const dark of [false, true]) expect(new Set(paletteColors(p.id, dark)).size, p.id).toBe(8);
    for (const dark of [false, true]) expect(paletteColors("standard", dark)).toEqual(Array.from({ length: 8 }, (_x, i) => STANDARD[dark ? "dark" : "light"][`--s${i + 1}`]));
    expect(tokensOf({ chart: "deep" }, false)["--s1"]).toBe(paletteColors("deep", false)[0]);
  });
});

it("地図・カレンダー・立体は中身を拡大せず、文字の大きさの変数を当てる", () => {
  expect(plainBody({ kind: "map" })).toBe(true);
  expect(plainBody({ kind: "view", view: { part: "building_3d" } })).toBe(true);
  expect(plainBody({ kind: "view", view: { part: "clock" } })).toBe(false);
  expect(plainBody({ kind: "table" })).toBe(false);
  expect(textVars(1)).toEqual({});
  expect(textVars(1.5)["--fs"]).toBe("1.5");
});
