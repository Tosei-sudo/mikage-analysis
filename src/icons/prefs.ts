// ネットワーク図の種類ごとのアイコン（表示の好みとしてこのブラウザに残す）と、アイコンのファイル（.json）。
// 地図の値ごとのアイコンは層の決め方に持つ（分析ノートに残る）。ブラウザには残さない（値は業務のデータのことがある）。
import { store } from "../core/util.js";
import { cleanIcon, cleanIcons, type IconSpec } from "./icons";

export const STORE_ICONS = "mikage.analysis.icons";
/** アイコンのファイルの印。 */
export const ICON_FILE = "mikage-analysis-icons";

type Listener = () => void;
const listeners = new Set<Listener>();
// はじめて使うときに読む（モジュールを読む順によっては、読み込みの時点で store がまだない）
let loaded: Record<string, IconSpec> | null = null;
const all = (): Record<string, IconSpec> => (loaded ??= readStore());

function readStore(): Record<string, IconSpec> {
  try {
    const raw = store.get(STORE_ICONS);
    return raw ? cleanMap(JSON.parse(raw)?.kinds) : {};
  } catch {
    return {};
  }
}
function writeStore(): void {
  const kinds = all();
  store.set(STORE_ICONS, Object.keys(kinds).length ? JSON.stringify({ version: 1, kinds }) : null);
}
const cleanMap = cleanIcons;

/** 変わったら呼ぶ（図・凡例を描き直す）。 */
export function onIcons(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => {
  writeStore();
  for (const f of listeners) f();
};

/** 種類に選んだアイコン（なければ undefined = 元のまま）。 */
export const kindIcon = (kind: string): IconSpec | undefined => all()[kind];
export const kindIcons = (): Record<string, IconSpec> => ({ ...all() });
export function setKindIcon(kind: string, icon: IconSpec | undefined): void {
  const c = cleanIcon(icon);
  if (c) loaded = { ...all(), [kind]: c };
  else {
    const { [kind]: _gone, ...rest } = all();
    loaded = rest;
  }
  changed();
}
export function setKindIcons(next: Record<string, IconSpec>): void {
  loaded = cleanMap(next);
  changed();
}

/** 地図の値ごとのアイコン（このページの間だけ。読み込んだファイルの分を、あとで作る層にも使う）。 */
let values: Record<string, IconSpec> = {};
export const valueIcons = (): Record<string, IconSpec> => ({ ...values });
export function rememberValueIcons(next: Record<string, IconSpec>): void {
  values = { ...values, ...cleanMap(next) };
}
export function forgetValueIcon(key: string): void {
  const { [key]: _gone, ...rest } = values;
  values = rest;
}

/** 地図の層の値ごとのアイコン（地図が入れる）: 今の層の分を集める・読み込んだ分を今の層に使う（使った数）。 */
export interface ValueSource { get: () => Record<string, IconSpec>; apply: (v: Record<string, IconSpec>) => number }
let source: ValueSource = { get: () => ({ ...values }), apply: () => 0 };
export const valueSource = (): ValueSource => source;
export function setValueSource(s: ValueSource): void {
  source = s;
}

export interface IconFile { kinds: Record<string, IconSpec>; values: Record<string, IconSpec> }

/** ファイルの中身（種類ごと・地図の値ごと）。 */
export function iconFileText(file: IconFile): string {
  return JSON.stringify({ format: ICON_FILE, version: 1, kinds: file.kinds, values: file.values }, null, 1) + "\n";
}

/** ファイルを読む（違うファイル・壊れたファイルは日本語の理由で投げる）。 */
export function readIconFile(text: string): IconFile {
  let o: unknown;
  try {
    o = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("JSON として読み込み不可");
  }
  if (!o || typeof o !== "object" || (o as Record<string, unknown>).format !== ICON_FILE) throw new Error("アイコン以外のファイル（「アイコン」の「JSON で保存」で作ったファイルを選択）");
  const f = o as Record<string, unknown>;
  return { kinds: cleanMap(f.kinds), values: cleanMap(f.values) };
}
