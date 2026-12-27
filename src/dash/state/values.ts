// 共通の条件・条件のパネル・期間を選ぶ。
import { parameters } from "../../sql/text";
import { type Panel, type SelValue, affected, isTreeMode, OBS_KINDS } from "../model";
import { selectorValues } from "../selector";
import { isPeriod } from "../period";
import * as masters from "../masters";
import { layout, values, selections, period, syncHash } from "./core";
import { full } from "./answers";
import { selectorSelection, crossesTaxonomy, satLinked, refreshTrees } from "./selectors";
import { loadData, relink } from "./load";
import { schedule } from "./run";

// ---- 共通の条件・押して絞り込み ------------------------------------------------------------------------

export function setValues(patch: Record<string, string>): void {
  const changed = Object.keys(patch).filter((k) => (values.peek()[k] ?? "") !== patch[k]);
  if (!changed.length) return;
  values.value = { ...values.peek(), ...patch };
  syncHash();
  const set = new Set(changed);
  const reload = layout.peek().data.filter((d) => d.lang === "sql" && parameters(d.text).some((n) => set.has(n))).map((d) => d.name);
  if (reload.length) loadData(reload);
  schedule(affected(layout.peek().panels, changed).map((p) => p.id));
}

/** 押して絞り込み: 押した値を入れる（同じ値をもう一度押すと外す）。 */
export function pick(p: Panel, value: unknown): void {
  if (!p.pick) return;
  const v = value === null || value === undefined ? "" : String(value);
  setValues({ [p.pick.param]: values.peek()[p.pick.param] === v ? "" : v });
}

// ---- 条件のパネル --------------------------------------------------------------------------------------

/** MIKAGE の基礎情報を読む（分類のツリー・衛星の条件のパネルがあれば）。読めたら、その選択の条件を作り直す。 */
export function loadMasters(panels: Panel[] = layout.peek().panels): void {
  // 動静表・個体のカードは個体名・分類の並び・諸元（分類体系）、カードは地名も
  const want = [...new Set(panels.flatMap((p): masters.MasterKind[] => (p.kind === "selector" && p.selector && isTreeMode(p.selector.mode) ? [p.selector.mode as masters.MasterKind]
    : p.kind === "presence" || crossesTaxonomy(p) ? ["taxonomy"] : OBS_KINDS.has(p.kind) ? ["taxonomy", "area"] : [])))];
  if (!want.includes("satellite") && satLinked()) want.push("satellite");
  // 衛星名でつないでいれば、別名が読めたら全部を問い直す（つなぐ列の条件も衛星カタログの別名で比べるため）
  if (want.length) void masters.load(want, () => (want.includes("satellite") && satLinked() ? (refreshTrees(), relink()) : reselectTrees()));
}

/** 分類のツリー・衛星の選択の条件を、今の基礎情報で作り直す（衛星の別名などが読めたあと）。 */
export function reselectTrees(): void {
  if (refreshTrees()) relink();
  else relink(layout.peek().panels.filter((p) => p.kind === "selector" && p.selector && isTreeMode(p.selector.mode)).map((p) => p.id));
}

/** 条件のパネルで選ぶ（データを絞る・共通の条件に入れる。null は解除）。 */
export function setSelector(p: Panel, v: SelValue | null): void {
  const s = p.selector;
  if (!s) return;
  if (s.param) {
    setValues(selectorValues(s, v));
    return;
  }
  const sel = selectorSelection(p, v);
  const others = selections.peek().filter((x) => x.panel !== p.id);
  selections.value = sel ? [...others, sel] : others;
  relink();
}

// ---- 期間 ----------------------------------------------------------------------------------------------

/** 期間を変える（データのパネルを絞り直す）。 */
export function setPeriod(v: string): void {
  if (v === period.peek()) return;
  period.value = v === "" || isPeriod(v) ? v : "all";
  full.clear();
  relink();
}
