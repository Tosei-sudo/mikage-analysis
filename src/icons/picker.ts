// アイコンを選ぶ画面: 形・色・同梱の絵・自分の画像。ネットワーク図の種類の一覧と、アイコンのファイルの書き出し・読み込み。
import { GROUPS, KINDS as KIND_TABLE, KIND_ORDER } from "../core/schema.js";
import { el } from "../core/util.js";
import { modal, status } from "../core/esri.js";
import { saveText, fileStamp } from "../export/save";
import { GLYPHS, SHAPES, iconElement, readImageFile, type IconSpec, type Shape } from "./icons";
import { iconFileText, kindIcon, kindIcons, readIconFile, rememberValueIcons, setKindIcon, setKindIcons, valueSource } from "./prefs";

/** 元のアイコンとの違いだけ（同じなら undefined）。画像を選んだら、形と絵は残さない。baseColor は元の色。 */
export function iconDiff(cur: IconSpec, base: IconSpec, baseColor = ""): IconSpec | undefined {
  const out: IconSpec = {};
  if (cur.image) out.image = cur.image;
  else {
    if (cur.shape && cur.shape !== (base.shape ?? "circle")) out.shape = cur.shape;
    if (cur.glyph && cur.glyph !== base.glyph) out.glyph = cur.glyph;
  }
  if (cur.color && cur.color.toLowerCase() !== (base.color ?? baseColor).toLowerCase()) out.color = cur.color;
  return Object.keys(out).length ? out : undefined;
}

/** CSS の色（var(--s1)・rgb()・#rgb）を #rrggbb に（色のピッカーの値）。 */
export function hexColor(css: string): string {
  const probe = el("i", { style: `color:${css};display:none` }) as HTMLElement;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(c);
  return m ? "#" + [m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("") : "#888888";
}

export interface PickOptions {
  title: string;
  /** 今見えているアイコン。 */
  current: IconSpec;
  /** 元のアイコン（「元に戻す」で戻る）。 */
  base: IconSpec;
  /** 色も選ぶ（地図で値の大きさの色分けをしている層は選ばない）。 */
  colors: boolean;
  /** 元の色（CSS の色。色を選ばなければこの色で描く）。 */
  color: string;
}

/** よく使う色（グラフと同じ 8 色）。 */
const SWATCHES = Array.from({ length: 8 }, (_x, i) => `var(--s${i + 1})`);

/** アイコンを選ぶ。決めたら選んだアイコン（元との違いでなく全部）、「元に戻す」は "reset"、やめたら null。 */
export function pickIcon(o: PickOptions): Promise<IconSpec | "reset" | null> {
  let cur: IconSpec = { ...o.base, ...o.current };
  const preview = el("div", { class: "icoPreview" });
  const shapeRow = el("div", { class: "icoChoices", role: "group", "aria-label": "形" });
  const colorRow = el("div", { class: "icoChoices", role: "group", "aria-label": "色" });
  const glyphGrid = el("div", { class: "icoChoices glyphs", role: "group", "aria-label": "絵" });
  const imageNote = el("p", { class: "note" });
  const color = () => (o.colors && cur.color ? cur.color : o.color);
  const press = (b: HTMLElement, on: boolean) => { b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); };
  const shapeButtons = SHAPES.map(([s, label]) => el("button", { type: "button", class: "ico", title: label, "aria-label": label, onclick: () => { cur = { ...cur, shape: s, image: undefined }; render(); } }));
  const swatchHex = SWATCHES.map(hexColor);
  const colorButtons = SWATCHES.map((c, i) => el("button", { type: "button", class: "swatch", title: `色 ${i + 1}`, "aria-label": `色 ${i + 1}`, style: `background:${c}`, onclick: () => { cur = { ...cur, color: swatchHex[i] }; render(); } }));
  const picker = el("input", { type: "color", class: "colorPick", title: "色を自由に選ぶ", "aria-label": "色を選ぶ", oninput: (e: Event) => { cur = { ...cur, color: (e.target as HTMLInputElement).value }; render(); } }) as HTMLInputElement;
  const baseHex = hexColor(o.color);
  const none = el("button", { type: "button", class: "ico none", title: "絵なし", "aria-label": "絵なし", text: "なし", onclick: () => { cur = { ...cur, glyph: undefined, image: undefined }; render(); } });
  const glyphButtons = GLYPHS.map((g) => el("button", { type: "button", class: "ico", title: g.label, "aria-label": g.label, onclick: () => { cur = { ...cur, glyph: g.id, image: undefined }; render(); } }));
  const file = el("input", { type: "file", accept: "image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp,.svg", class: "hidden", "aria-label": "画像のファイル" }) as HTMLInputElement;
  const err = el("p", { class: "err" });
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    err.textContent = "";
    try {
      cur = { ...cur, image: await readImageFile(f) };
      render();
    } catch (e) {
      err.textContent = (e as Error).message;
    }
  });
  const pickImage = el("button", { type: "button", class: "small", text: "画像を選ぶ…", onclick: () => file.click() });
  const dropImage = el("button", { type: "button", class: "small", text: "画像を外す", onclick: () => { cur = { ...cur, image: undefined }; render(); } });
  function render() {
    const c = color();
    preview.replaceChildren(iconElement(cur, c, 48, false, "見本"));
    shapeButtons.forEach((b, i) => { b.replaceChildren(iconElement({ shape: SHAPES[i][0] }, c, 22)); press(b, !cur.image && (cur.shape ?? "circle") === SHAPES[i][0]); });
    const now = (cur.color ?? baseHex).toLowerCase();
    colorButtons.forEach((b, i) => press(b, now === swatchHex[i]));
    picker.value = now;
    press(none, !cur.glyph && !cur.image);
    glyphButtons.forEach((b, i) => { b.replaceChildren(iconElement({ shape: cur.shape, glyph: GLYPHS[i].id }, c, 26)); press(b, !cur.image && cur.glyph === GLYPHS[i].id); });
    imageNote.textContent = cur.image ? "画像を選んでいる（形と絵は使わない）。" : "PNG・JPEG・SVG などを 64 px 四方に縮めて持つ。";
    dropImage.toggleAttribute("disabled", !cur.image);
  }
  shapeRow.append(...shapeButtons);
  colorRow.append(...colorButtons, picker);
  glyphGrid.append(none, ...glyphButtons);
  render();
  return modal(o.title, [
    el("div", { class: "icoPick" },
      preview,
      el("div", {},
        el("div", { class: "icoLabel", text: "形" }), shapeRow,
        o.colors ? el("div", { class: "icoLabel", text: "色（右端で自由に選ぶ）" }) : null, o.colors ? colorRow : null)),
    el("div", { class: "icoLabel", text: "絵（形の中に白で描く）" }), glyphGrid,
    el("div", { class: "icoLabel", text: "自分の画像" }), el("div", { class: "bar left" }, pickImage, dropImage, file), imageNote, err,
  ], [{ label: "やめる", value: null }, { label: "元に戻す", value: "reset" }, { label: "決める", value: "ok", cls: "primary" }],
  async (v: string) => (v === "reset" ? "reset" : cur)) as Promise<IconSpec | "reset" | null>;
}

// ---- ネットワーク図の種類 ------------------------------------------------------------------------

const KINDS = KIND_TABLE as Record<string, { label: string; group: string; shape: Shape }>;

/** 種類の元のアイコン（形は種類）。 */
export const kindBase = (kind: string): IconSpec => ({ shape: KINDS[kind].shape });
/** 種類の元の色の番号（まとまりの色、--s1〜--s8）。 */
export const kindSlot = (kind: string): number => GROUPS.find((g) => g.id === KINDS[kind].group)!.slot;
/** 種類の今のアイコン。 */
export const kindNow = (kind: string): IconSpec => ({ ...kindBase(kind), ...kindIcon(kind) });
/** 種類の今の色（CSS の色）。 */
export const kindColor = (kind: string): string => kindIcon(kind)?.color ?? `var(--s${kindSlot(kind)})`;

/** 「アイコン」の画面: 種類ごとに変える・ファイルに書き出す・読み込む・元に戻す。 */
export function openIconDialog(): Promise<unknown> {
  const list = el("div", { class: "icoList" });
  const render = () => {
    list.replaceChildren();
    for (const g of GROUPS) {
      list.append(el("div", { class: "grpHead", text: g.label }));
      for (const k of KIND_ORDER.filter((x: string) => KINDS[x].group === g.id)) {
        const now = kindNow(k);
        const custom = Boolean(kindIcon(k));
        list.append(el("div", { class: "icoRow" },
          iconElement(now, kindColor(k), 20),
          el("span", { text: KINDS[k].label }),
          el("span", { class: "spacer" }),
          el("button", { type: "button", class: "small", text: "変える…", "aria-label": `${KINDS[k].label}のアイコンを変える`, onclick: async () => {
            const base = `var(--s${kindSlot(k)})`;
            const got = await pickIcon({ title: `${KINDS[k].label}のアイコン`, current: now, base: kindBase(k), colors: true, color: base });
            if (got === null) return;
            setKindIcon(k, got === "reset" ? undefined : iconDiff(got, kindBase(k), hexColor(base)));
            render();
          } }),
          el("button", { type: "button", class: "small", text: "元に戻す", disabled: !custom, "aria-label": `${KINDS[k].label}のアイコンを元に戻す`, onclick: () => { setKindIcon(k, undefined); render(); } })));
      }
    }
  };
  render();
  const input = el("input", { type: "file", accept: ".json,application/json", class: "hidden", "aria-label": "アイコンのファイル" }) as HTMLInputElement;
  const msg = el("p", { class: "note" });
  input.addEventListener("change", async () => {
    const f = input.files?.[0];
    input.value = "";
    if (!f) return;
    try {
      const got = readIconFile(await f.text());
      setKindIcons(got.kinds);
      rememberValueIcons(got.values);
      const n = valueSource().apply(got.values);
      msg.textContent = `読み込んだ: 種類 ${Object.keys(got.kinds).length}・地図の値 ${Object.keys(got.values).length}${n ? `（今の層の ${n} 個に使った）` : ""}`;
      render();
    } catch (e) {
      msg.textContent = `読み込めない: ${(e as Error).message}`;
    }
  });
  return modal("アイコン", [
    el("p", { class: "note", text: "ネットワーク図の種類ごとに、形・色・絵（または自分の画像）を変える。このブラウザに残る。地図の点の記号は、地図の層の「記号」で変える。「書き出す」で .json にすると、ほかの人も「読み込む」で同じアイコンにできる（地図の値ごとの記号も入る）。" }),
    list,
    el("div", { class: "bar left" },
      el("button", { type: "button", class: "small", text: "書き出す…", onclick: () => {
        saveText(`アイコン_${fileStamp()}.json`, iconFileText({ kinds: kindIcons(), values: valueSource().get() }), "application/json");
        status("アイコンを書き出した");
      } }),
      el("button", { type: "button", class: "small", text: "読み込む…", onclick: () => input.click() }),
      el("button", { type: "button", class: "small", text: "すべて元に戻す", onclick: () => { setKindIcons({}); render(); } }),
      input),
    msg,
  ], [{ label: "閉じる", value: null, cls: "primary" }]);
}
