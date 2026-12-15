// SPARQL の例（設定ファイルにある表に合わせる）と、「つながりで数える」（起点の種類 → 関係 → 数える種類）。
import { KINDS, TABLES } from "../core/schema.js";
import type { Table } from "../sql/esri-read";
import { KIND_NAME, REL_FROM, REL_TO, ROW_KIND_NAME, relationName } from "./names";

export interface SparqlExample { name: string; text: string }

/** 設定ファイルにある表に合う例。 */
export function sparqlExamples(tables: Table[]): SparqlExample[] {
  const has = (...t: string[]) => t.every((x) => tables.some((y) => y.kind === x));
  const role = (t: string, r: string, fallback: string) => tables.find((y) => y.kind === t)?.roles[r] || fallback;
  const out: SparqlExample[] = [];
  if (has("TBL_ORGANIZATION", "TBL_ORG_LINK")) out.push({
    name: "組織ごとの、所属する対象物の数",
    text: `SELECT ?組織 ?名前 (COUNT(DISTINCT ?対象物) AS ?対象物の数)
WHERE {
  ?組織 a 種類:組織 ; rdfs:label ?名前 ; 関係:所属 ?対象物 .
  ?対象物 a 種類:対象物 .
}
GROUP BY ?組織 ?名前
ORDER BY DESC(?対象物の数)`,
  });
  if (has("TBL_NAMED_AREA")) out.push({
    name: "地域ごとの、下にあるすべての地域の数（関係:上位 を何段もたどる）",
    text: `SELECT ?地域 ?名前 (COUNT(DISTINCT ?下) AS ?下の地域の数)
WHERE {
  ?下 関係:上位+ ?地域 .
  ?地域 a 種類:地域 ; rdfs:label ?名前 .
}
GROUP BY ?地域 ?名前
ORDER BY DESC(?下の地域の数)`,
  });
  if (has("TBL_OBSERVATION")) out.push({
    name: "対象物ごとの、観測記録の数と最後の撮像日時",
    text: `SELECT ?対象物 ?名前 (COUNT(?記録) AS ?記録の数) (MAX(?日時) AS ?最後)
WHERE {
  ?記録 a 種類:観測記録 ; 関係:対象物 ?対象物 ; 属性:${role("TBL_OBSERVATION", "imageTime", "IMAGE_TIME")} ?日時 .
  ?対象物 rdfs:label ?名前 .
}
GROUP BY ?対象物 ?名前
ORDER BY DESC(?記録の数)`,
  });
  if (has("TBL_IMAGING_REQUEST", "TBL_REQUEST_HISTORY")) out.push({
    name: "撮像依頼ごとの、撮れた画像と、その画像の観測記録の数",
    text: `SELECT ?依頼 ?名前 (COUNT(DISTINCT ?画像) AS ?画像の数) (COUNT(DISTINCT ?記録) AS ?記録の数)
WHERE {
  ?依頼 a 種類:撮像依頼 ; rdfs:label ?名前 .
  OPTIONAL {
    ?依頼 関係:撮像 ?画像 .
    OPTIONAL { ?記録 a 種類:観測記録 ; 関係:画像 ?画像 }
  }
}
GROUP BY ?依頼 ?名前
ORDER BY DESC(?記録の数)`,
  });
  if (has("TBL_BUILDING", "TBL_BUILDING_AREA_LINK")) out.push({
    name: "地域に紐付いていない建物",
    text: `SELECT ?建物 ?名前
WHERE {
  ?建物 a 種類:建物 ; rdfs:label ?名前 .
  FILTER NOT EXISTS { ?行 a 種類:${ROW_KIND_NAME.TBL_BUILDING_AREA_LINK} ; 関係:元 ?建物 }
}
ORDER BY ?名前`,
  });
  if (has("TBL_EVENT", "TBL_EVENT_LINK")) out.push({
    name: "イベントごとの、紐付いた記録の種類ごとの数",
    text: `SELECT ?イベント ?名前 ?種類 (COUNT(?相手) AS ?数)
WHERE {
  ?イベント a 種類:イベント ; rdfs:label ?名前 ; 関係:イベント ?相手 .
  ?相手 a ?種類 .
}
GROUP BY ?イベント ?名前 ?種類
ORDER BY ?イベント ?種類`,
  });
  if (has("TBL_ORGANIZATION")) out.push({
    name: "組織の上下を図で表示（CONSTRUCT → ネットワーク図に表示）",
    text: `CONSTRUCT { ?下 関係:上位 ?上 . ?下 rdfs:label ?名前 }
WHERE { ?下 a 種類:組織 ; 関係:上位 ?上 ; rdfs:label ?名前 }`,
  });
  return out;
}

// ---- つながりで数える ------------------------------------------------------------------------

/** 種類から出ていく・入ってくる関係（core/schema.js の refs・edges から）。 */
export interface Step { relation: string; dir: "out" | "in"; to: string; via?: string }

/** 表がある（設定ファイルにある）種類から使える、関係の一覧。 */
export function stepsFrom(kind: string, tables: Table[]): Step[] {
  const have = new Set(tables.map((t) => t.kind));
  const out: Step[] = [];
  const add = (s: Step) => { if (!out.some((x) => x.relation === s.relation && x.dir === s.dir && x.to === s.to && x.via === s.via)) out.push(s); };
  for (const s of TABLES as any[]) {
    if (!have.has(s.t)) continue;
    if (s.kind === kind && s.pathRole) add({ relation: "上位", dir: "out", to: kind });
    for (const r of s.refs ?? []) {
      if (s.kind === kind) add({ relation: relationName(r.label), dir: "out", to: r.by === "path" ? "class" : r.kind });
      if ((r.by === "path" ? "class" : r.kind) === kind && s.kind) add({ relation: relationName(r.label), dir: "in", to: s.kind });
    }
    for (const e of s.edges ?? []) {
      const targets: string[] = e.typed ? [...new Set(Object.values(e.typed.types) as string[])] : [e.to[0]];
      // 紐付けの表は、行を通る（関係の名前が行の値でも数えられる）
      if (e.from[0] === kind) for (const t of targets) add({ relation: e.labelRole ? "" : relationName(e.label), dir: "out", to: t, via: s.t });
      if (targets.includes(kind)) add({ relation: e.labelRole ? "" : relationName(e.label), dir: "in", to: e.from[0], via: s.t });
    }
  }
  return out;
}

export const stepLabel = (s: Step) => {
  const target = KIND_NAME[s.to] ?? s.to;
  if (s.via) return `${ROW_KIND_NAME[s.via]}${s.dir === "out" ? " の相手" : " で指す側"}（${target}）`;
  return s.dir === "out" ? `関係:${s.relation} → ${target}` : `${target} から 関係:${s.relation}（逆向き）`;
};

export interface LinkCount { from: string; step: number; to: string }

/** 「つながりで数える」の SPARQL。 */
export function linkSparql(from: string, step: Step | null, to: string): string {
  const k = (x: string) => `種類:${KIND_NAME[x]}`;
  const lines = [`  ?起点 a ${k(from)} .`, "  OPTIONAL { ?起点 rdfs:label ?名前 }"];
  if (step?.via) {
    const [a, b] = step.dir === "out" ? [REL_FROM, REL_TO] : [REL_TO, REL_FROM];
    lines.push(`  ?行 a 種類:${ROW_KIND_NAME[step.via]} ; 関係:${a} ?起点 ; 関係:${b} ?相手 .`);
  } else if (step) lines.push(step.dir === "out" ? `  ?起点 関係:${step.relation} ?相手 .` : `  ?相手 関係:${step.relation} ?起点 .`);
  if (step && to) lines.push(`  ?相手 a ${k(to)} .`);
  if (!step) return `SELECT ?起点 ?名前\nWHERE {\n${lines.join("\n")}\n}\nORDER BY ?名前`;
  return `SELECT ?起点 ?名前 (COUNT(DISTINCT ?相手) AS ?数)\nWHERE {\n${lines.join("\n")}\n}\nGROUP BY ?起点 ?名前\nORDER BY DESC(?数)`;
}

/** 設定ファイルにある表から作れる種類（表のない 対象物 は、観測記録などがあれば）。 */
export function kindsIn(tables: Table[]): string[] {
  const have = new Set(tables.map((t) => t.kind));
  const out = new Set<string>();
  for (const s of TABLES as any[]) {
    if (!have.has(s.t)) continue;
    if (s.kind) out.add(s.kind);
    for (const r of s.refs ?? []) out.add(r.by === "path" ? "class" : r.kind);
    for (const e of s.edges ?? []) { out.add(e.from[0]); if (e.to) out.add(e.to[0]); }
  }
  return Object.keys(KINDS).filter((k) => out.has(k));
}

/** 関係の一覧（設定ファイルにある表から。名前・元の種類・先の種類。行の値が名前になるものは note に）。 */
export function relationsIn(tables: Table[]): { relation: string; from: string; to: string; note: string }[] {
  const have = new Set(tables.map((t) => t.kind));
  const out: { relation: string; from: string; to: string; note: string }[] = [];
  const add = (relation: string, from: string, to: string, note = "") => {
    if (!out.some((x) => x.relation === relation && x.from === from && x.to === to)) out.push({ relation, from, to, note });
  };
  for (const s of TABLES as any[]) {
    if (!have.has(s.t)) continue;
    if (s.pathRole) add("上位", s.kind, s.kind);
    for (const r of s.refs ?? []) add(relationName(r.label), s.kind, r.by === "path" ? "class" : r.kind);
    for (const e of s.edges ?? []) {
      const targets: string[] = e.typed ? [...new Set(Object.values(e.typed.types) as string[])] : [e.to[0]];
      for (const t of targets) add(relationName(e.label), e.from[0], t, e.labelRole ? `${ROW_KIND_NAME[s.t]}の値が名前（空なら ${relationName(e.label)}）` : "");
    }
  }
  return out.sort((a, b) => a.relation.localeCompare(b.relation, "ja"));
}
