// 可動部のパネルが読むもの: 観測記録の可動部（TBL_OBS_PART）と分類体系の平面図（TBL_TAXONOMY の PART_PLAN と、
// 既知の個体が自分で持つ TBL_TAXONOMY_MEMBER の PART_PLAN）。
// ArcGIS へは query だけ（SQL の画面と同じ読み方。覚えたものは表の更新日時で読み直す）。表がなければ理由。ダッシュボードをまたいで使うので、
// 表示の上限（core/limit.ts）によらず読み、使う所（book）で除く（どの表にも行ごとの区分はない）。
import { computed, signal } from "@preact/signals-react";
import { limit, nameOver } from "../core/limit";
import { SC } from "../core/schema.js";
import * as sql from "../ui/sql/state";
import { quoteName } from "../sql/text";
import { type PartRow, type PlanBook, kindPath, partRowOf, planOf } from "./obs-parts";
import { splitList } from "./trees";

export interface PartsBook {
  rows: PartRow[];
  plans: PlanBook;
  /** 読めなかった理由・ない表（"" はなし）。 */
  note: string;
}

const all = signal<PartsBook | null>(null);
export const book = computed<PartsBook | null>(() => {
  const [x, b] = [limit.value, all.value];
  if (!x || !b) return b;
  const plans: PlanBook = nameOver(x, "TBL_TAXONOMY") ? { plans: new Map() } : nameOver(x, "TBL_TAXONOMY_MEMBER") ? { plans: b.plans.plans } : b.plans;
  return { ...b, rows: nameOver(x, "TBL_OBS_PART") ? [] : b.rows, plans };
});
export const state = signal<"idle" | "running" | "done" | "error">("idle");
export const error = signal("");

const roles = SC.tables as Record<string, Record<string, string>>;
function tableOf(kind: string): { name: string; col: (role: string) => string } | null {
  const t = sql.tables.peek().find((x) => x.kind === kind);
  return t ? { name: t.name, col: (role) => t.roles[role] || roles[kind]?.[role] || role } : null;
}

async function read(kind: string, wanted: string[]): Promise<{ rows: unknown[][]; at: (role: string) => number } | null> {
  const t = tableOf(kind);
  if (!t) return null;
  const a = await sql.query("sql", `SELECT * FROM ${quoteName(t.name)}`, {}, { force: true, over: null });
  const idx = new Map(wanted.map((r) => [r, a.columns.findIndex((c) => c.toUpperCase() === t.col(r).toUpperCase())]));
  return { rows: a.rows as unknown[][], at: (role) => idx.get(role) ?? -1 };
}

let running: Promise<void> | null = null;

/** 読む（読んでいる間は同じものを待つ）。 */
export function load(): Promise<void> {
  if (running) return running;
  state.value = "running";
  running = (async () => {
    try {
      const notes: string[] = [];
      const parts = await read("TBL_OBS_PART", ["recordId", "partId", "name", "state", "angle", "value", "pos"]);
      if (!parts) notes.push("設定ファイルに観測記録の可動部の表（observationStores[].parts）なし");
      const rows = parts
        ? parts.rows.map((r) => {
          const v = (role: string) => (parts.at(role) >= 0 ? r[parts.at(role)] : null);
          return partRowOf(v("recordId"), v("partId"), v("name"), v("state"), v("angle"), v("value"), v("pos"));
        }).filter((x): x is PartRow => x !== null)
        : [];
      const tax = await read("TBL_TAXONOMY", ["path", "plan"]);
      if (!tax) notes.push("設定ファイルに分類体系の表なし（平面図なし）");
      else if (tax.at("plan") < 0) notes.push("分類体系に平面図の列（PART_PLAN）なし");
      const plans: PlanBook = { plans: new Map() };
      for (const r of tax?.rows ?? []) {
        const path = kindPath(String(r[tax!.at("path")] ?? ""));
        const plan = tax!.at("plan") >= 0 ? planOf(r[tax!.at("plan")]) : null;
        if (path.length && plan) plans.plans.set(path.join(" > "), plan);
      }
      // 個体の平面図（個体の表・列がなければ分類のものだけ）。平面図のない個体も入れる（同じ名前の別の個体と取り違えない）
      const mem = await read("TBL_TAXONOMY_MEMBER", ["id", "path", "name", "aliases", "plan"]).catch(() => null);
      if (mem && mem.at("plan") >= 0) {
        const members = mem.rows.map((r) => {
          const v = (role: string) => (mem.at(role) >= 0 ? r[mem.at(role)] : null);
          return { id: String(v("id") ?? "").trim(), path: kindPath(String(v("path") ?? "")), name: String(v("name") ?? "").trim(), aliases: splitList(v("aliases")), plan: planOf(v("plan")) };
        }).filter((m) => m.name && m.path.length);
        if (members.some((m) => m.plan)) plans.members = members;
      }
      all.value = { rows, plans, note: notes.join("。") };
      state.value = "done";
      error.value = "";
    } catch (e) {
      state.value = "error";
      error.value = (e as Error).message;
    } finally {
      running = null;
    }
  })();
  return running;
}
