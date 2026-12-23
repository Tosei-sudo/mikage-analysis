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

/** CSS の色（var(--s1)・rgb()・#rgb）を #rrggbb に（色のピッカーの値。at はその要素の中での色）。 */
export function hexColor(css: string, at: Element | null = null): string {
  const probe = el("i", { style: `color:${css};display:none` }) as HTMLElement;
  (at ?? document.body).append(probe);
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
  const glyphGrid = el("div", { class: "icoChoices glyphs", role: "group", "aria-label": "図柄" });
  const imageNote = el("p", { class: "note" });
  const color = () => (o.colors && cur.color ? cur.color : o.color);
  const press = (b: HTMLElement, on: boolean) => { b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); };
  const shapeButtons = SHAPES.map(([s, label]) => el("button", { type: "button", class: "ico", title: label, "aria-label": label, onclick: () => { cur = { ...cur, shape: s, image: undefined }; render(); } }));
  const swatchHex = SWATCHES.map((c) => hexColor(c));
  const colorButtons = SWATCHES.map((c, i) => el("button", { type: "button", class: "swatch", title: `色 ${i + 1}`, "aria-label": `色 ${i + 1}`, style: `background:${c}`, onclick: () => { cur = { ...cur, color: swatchHex[i] }; render(); } }));
  const picker = el("input", { type: "color", class: "colorPick", title: "色を自由に選択", "aria-label": "色を選択", oninput: (e: Event) => { cur = { ...cur, color: (e.target as HTMLInputElement).value }; render(); } }) as HTMLInputElement;
  const baseHex = hexColor(o.color);
  const none = el("button", { type: "button", class: "ico none", title: "図柄なし", "aria-label": "図柄なし", text: "なし", onclick: () => { cur = { ...cur, glyph: undefined, image: undefined }; render(); } });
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
  const pickImage = el("button", { type: "button", class: "small", text: "参照", onclick: () => file.click() });
  const dropImage = el("button", { type: "button", class: "small", text: "画像を解除", onclick: () => { cur = { ...cur, image: undefined }; render(); } });
  function render() {
    const c = color();
    preview.replaceChildren(iconElement(cur, c, 48, false, "見本"));
    shapeButtons.forEach((b, i) => { b.replaceChildren(iconElement({ shape: SHAPES[i][0] }, c, 22)); press(b, !cur.image && (cur.shape ?? "circle") === SHAPES[i][0]); });
    const now = (cur.color ?? baseHex).toLowerCase();
    colorButtons.forEach((b, i) => press(b, now === swatchHex[i]));
    picker.value = now;
    press(none, !cur.glyph && !cur.image);
    glyphButtons.forEach((b, i) => { b.replaceChildren(iconElement({ shape: cur.shape, glyph: GLYPHS[i].id }, c, 26)); press(b, !cur.image && cur.glyph === GLYPHS[i].id); });
    imageNote.textContent = cur.image ? "画像を使用中（形と図柄は使わない）" : "PNG・JPEG・SVG などを 64 px 四方に縮小して保持";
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
        o.colors ? el("div", { class: "icoLabel", text: "色（右端で自由に選択）" }) : null, o.colors ? colorRow : null)),
    el("div", { class: "icoLabel", text: "図柄（形の中に白で表示）" }), glyphGrid,
    el("div", { class: "icoLabel", text: "自分の画像" }), el("div", { class: "bar left" }, pickImage, dropImage, file), imageNote, err,
  ], [{ label: "取消", value: null }, { label: "標準に戻す", value: "reset" }, { label: "決定", value: "ok", cls: "primary" }],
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
          el("button", { type: "button", class: "small", text: "変更…", "aria-label": `${KINDS[k].label}のアイコンを変更`, onclick: async () => {
            const base = `var(--s${kindSlot(k)})`;
            const got = await pickIcon({ title: `${KINDS[k].label}のアイコン`, current: now, base: kindBase(k), colors: true, color: base });
            if (got === null) return;
            setKindIcon(k, got === "reset" ? undefined : iconDiff(got, kindBase(k), hexColor(base)));
            render();
          } }),
          el("button", { type: "button", class: "small", text: "標準に戻す", disabled: !custom, "aria-label": `${KINDS[k].label}のアイコンを標準に戻す`, onclick: () => { setKindIcon(k, undefined); render(); } })));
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
      msg.textContent = `インポート: 種類 ${Object.keys(got.kinds).length}・地図の値 ${Object.keys(got.values).length}${n ? `（現在のレイヤーの ${n} 個に適用）` : ""}`;
      render();
    } catch (e) {
      msg.textContent = `インポートに失敗: ${(e as Error).message}`;
    }
  });
  return modal("アイコン", [
    el("p", { class: "note", text: "ネットワーク図の種類ごとに、形・色・図柄（または自分の画像）を変更。このブラウザに保存。地図の点の記号は、地図のレイヤーの「記号」で変更。「JSON で保存」したファイルを他の人が「ファイルからインポート」すると、同じアイコンを再現（地図の値ごとの記号も含む）" }),
    list,
    el("div", { class: "bar left" },
      el("button", { type: "button", class: "small", text: "JSON で保存", onclick: () => {
        saveText(`アイコン_${fileStamp()}.json`, iconFileText({ kinds: kindIcons(), values: valueSource().get() }), "application/json", { what: "web-icons", used: null });
        status("アイコンを保存");
      } }),
      el("button", { type: "button", class: "small", text: "ファイルからインポート", onclick: () => input.click() }),
      el("button", { type: "button", class: "small", text: "すべて標準に戻す", onclick: () => { setKindIcons({}); render(); } }),
      input),
    msg,
  ], [{ label: "閉じる", value: null, cls: "primary" }]);
}
