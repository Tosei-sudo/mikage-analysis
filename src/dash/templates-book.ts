// テンプレートの一覧（選ぶ窓 TemplatesDialog.tsx が出す）: 場面ごとの見出し・検索・見取り図（パネルの並び）。
// テンプレートを足すとき: 場面のファイル（templates-work.ts …）に 1 つ書くと、その見出しの下に出る。DOM なし（単体テストが読む）。
import { SC } from "../core/schema.js";
import { COLS, KIND_LABEL, type Panel, compact, docked } from "./model";
import { inputPart } from "./inputs";
import { viewPart } from "./views";
import { Resolver, TEMPLATES, type TableInfo, type Template } from "./templates";
import { OBS_TEMPLATES } from "./templates-obs";
import { QUALITY_TEMPLATES } from "./templates-quality";
import { PLAN_TEMPLATES } from "./templates-plan";
import { WEATHER_TEMPLATES } from "./templates-weather";
import { TAXONOMY_TEMPLATES } from "./templates-taxonomy";
import { WORK_TEMPLATES } from "./templates-work";

export type TemplateGroup = "work" | "plan" | "obs" | "quality";
/** 見出し（この順）。 */
export const TEMPLATE_GROUPS: [TemplateGroup, string, string][] = [
  ["work", "現場の作業", "毎日の判読・確認・当直"], ["plan", "撮像計画", "依頼・予定・上限・衛星・天気"],
  ["obs", "観測と分析", "記録・個体・地名の動き"], ["quality", "品質と報告", "評価・精度・使われ方・まとめ"],
];

/** はじめからある 13 個の見出し。 */
const FIRST: Record<TemplateGroup, string[]> = {
  work: ["images", "done", "mine"],
  plan: ["captureRate", "adoption", "freshness", "satellites"],
  obs: ["observations", "areas", "lastSeen"],
  quality: ["alertCheck", "training", "featureUse"],
};
const first = (g: TemplateGroup) => FIRST[g].map((id) => TEMPLATES.find((t) => t.id === id)!);

/** 見出しごとのテンプレート。 */
export const TEMPLATE_BOOK: Record<TemplateGroup, Template[]> = {
  work: [...WORK_TEMPLATES, ...first("work")],
  plan: [...PLAN_TEMPLATES, ...WEATHER_TEMPLATES, ...first("plan")],
  obs: [...OBS_TEMPLATES, ...first("obs")],
  quality: [...QUALITY_TEMPLATES, ...TAXONOMY_TEMPLATES, ...first("quality")],
};
export const ALL_TEMPLATES: Template[] = TEMPLATE_GROUPS.flatMap(([g]) => TEMPLATE_BOOK[g]);

// ---- 見取り図 -----------------------------------------------------------------------------------------

/** 見取り図の塗り分け（見る・触るの見当がつくだけの 6 つ）。 */
export type PlanTone = "number" | "chart" | "map" | "list" | "input" | "view";
const TONES: Partial<Record<Panel["kind"], PlanTone>> = {
  number: "number", gauge: "number", goal: "number", chart: "chart", obsTrend: "chart", calendar: "chart", presence: "chart", map: "map", map3d: "map", input: "input", view: "view", imageCards: "view", satStatus: "view", masterCard: "view", card: "view",
};
/** 地図に近い表示の部品。 */
const MAP_VIEWS = new Set(["image_view", "cloud_map", "building_3d", "sky"]);

export interface PlanBox {
  x: number;
  y: number;
  w: number;
  h: number;
  tone: PlanTone;
  title: string;
}
export interface TemplatePlan {
  boxes: PlanBox[];
  rows: number;
  /** 上の欄の条件（期間の切り替えも）の数。 */
  top: number;
  /** 中のパネルの言葉（検索で見る・読み上げ）。 */
  words: string;
}

/** 表がすべてそろったときの表の一覧（見取り図は設定ファイルによらず同じ形）。 */
const everyTable = (): TableInfo[] => Object.entries(SC.tables as Record<string, Record<string, string>>).map(([kind, roles]) => ({ name: kind, kind, roles, columns: [] }));

const plans = new Map<string, TemplatePlan>();
/** テンプレートの見取り図（表がすべてそろったときのパネルの並び）。 */
export function planOf(t: Template): TemplatePlan {
  const had = plans.get(t.id);
  if (had) return had;
  const m = t.make(new Resolver(everyTable()));
  const shown = compact(m.panels).filter((p) => !docked(p));
  const boxes = shown.map((p): PlanBox => ({
    x: p.x, y: p.y, w: Math.min(p.w, COLS - p.x), h: p.h, title: p.title,
    tone: p.kind === "view" && MAP_VIEWS.has(p.view?.part ?? "") ? "map" : TONES[p.kind] ?? "list",
  }));
  const name = (p: Panel) => [p.title, p.kind === "input" ? inputPart(p.input?.part)?.label : p.kind === "view" ? viewPart(p.view?.part)?.label : KIND_LABEL[p.kind]].join(" ");
  const plan = { boxes, rows: Math.max(1, ...boxes.map((b) => b.y + b.h)), top: m.panels.filter((p) => p.dock === "top").length + (m.period ? 1 : 0), words: m.panels.map(name).join(" ") };
  plans.set(t.id, plan);
  return plan;
}

// ---- 検索 ---------------------------------------------------------------------------------------------

/** 比べる形（全角・半角、大文字・小文字、ひらがな・カタカナを問わない）。 */
const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

/** 検索の言葉（空白で区切ってすべて）に合うテンプレートを、見出しごとに（名前・説明・中のパネル・見出しの言葉で）。 */
export function searchTemplates(text: string): { group: TemplateGroup; label: string; hint: string; list: Template[] }[] {
  const words = plain(text).split(/\s+/).filter(Boolean);
  return TEMPLATE_GROUPS.map(([group, label, hint]) => ({
    group, label, hint,
    list: TEMPLATE_BOOK[group].filter((t) => {
      if (!words.length) return true;
      const all = plain(`${t.title} ${t.description} ${label} ${planOf(t).words}`);
      return words.every((w) => all.includes(w));
    }),
  })).filter((g) => g.list.length);
}
