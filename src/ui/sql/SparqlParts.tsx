// SPARQL の画面の部品: 左の種類・関係・例、「つながりで数える」、結果をネットワーク図に。
import { useEffect, useMemo, useState } from "react";
import { S, link, nodeOf, resolveStubs } from "../../core/data.js";
import { KINDS, TABLES } from "../../core/schema.js";
import type { Column } from "../../sql/engine";
import type { Table } from "../../sql/esri-read";
import { kindsIn, linkSparql, relationsIn, sparqlExamples, stepLabel, stepsFrom } from "../../sparql/examples";
import { KIND_NAME, RDFS_LABEL, ROW_KIND_NAME, compact } from "../../sparql/names";
import { recordOfCell, recordOfTerm } from "../../sparql/results";
import { guessColumns } from "./words";
import * as st from "./state";
import { BUILDER, BUILDER_ROW, ColumnList, ExampleButton, NavBox, NavHead, NavItem, PREVIEW } from "./parts";
import { InlineField, Note } from "@/components/app";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

const specOf = (t: Table) => (TABLES as any[]).find((s) => s.t === t.kind);
const columnsFor = (t: Table): Column[] => st.columnsOf.value[t.name] ?? guessColumns(t);

/** 左: 種類（▸ で属性）・行の表・関係・例。 */
export function SparqlNav({ insert }: { insert: (text: string) => void }) {
  const list = st.tables.value;
  const kinds = useMemo(() => kindsIn(list), [list]);
  const relations = useMemo(() => relationsIn(list), [list]);
  const rows = list.filter((t) => specOf(t) && !specOf(t).kind);
  const examples = useMemo(() => sparqlExamples(list), [list]);
  const [open, setOpen] = useState<string | null>(null);
  const tablesOf = (k: string) => list.filter((t) => specOf(t)?.kind === k);
  return (
    <NavBox>
      <NavHead>種類（{kinds.length}）</NavHead>
      <Note className="px-3 pb-1">{!list.length ? "設定ファイルを開くと、問える種類がここに並ぶ。"
        : "名前を押すと SPARQL に入る。▸ で属性（列）。表ごとの読み込み条件は「SQL」の表の一覧で決める（SPARQL も同じ条件で読む）。"}</Note>
      {kinds.map((k) => {
        const ts = tablesOf(k);
        const cols = [...new Map(ts.flatMap(columnsFor).map((c) => [c.name, c])).values()];
        return (
          <NavItem key={k} name={`種類:${KIND_NAME[k]}`} title="SPARQL に入れる" onName={() => insert(`種類:${KIND_NAME[k]}`)}
            open={open === k} onToggle={ts.length ? () => setOpen(open === k ? null : k) : undefined} toggleTitle="属性（列）"
            sub={`${(KINDS as any)[k].label}${ts.length ? `（${ts.map((t) => t.name).join("・")}）` : "（表はない。指す側の表から）"}・IRI は ${KIND_NAME[k]}:ID`}>
            <ColumnList items={cols.map((c) => ({ name: `属性:${c.name}`, note: c.alias, onClick: () => insert(`属性:${c.name}`) }))} />
          </NavItem>
        );
      })}
      {rows.length ? <NavHead>行の表（紐付け・履歴・詳細）</NavHead> : null}
      {rows.map((t) => (
        <NavItem key={t.name} name={`種類:${ROW_KIND_NAME[t.kind]}`} title="SPARQL に入れる" onName={() => insert(`種類:${ROW_KIND_NAME[t.kind]}`)}
          sub={`${t.name}・関係:元 で${specOf(t).detailOf ? "記録" : "紐付けの元"}${specOf(t).edges?.length ? "、関係:先 で相手" : ""}`} />
      ))}
      {relations.length ? <NavHead>関係</NavHead> : null}
      {relations.map((r) => (
        <NavItem key={`${r.relation}|${r.from}|${r.to}`} name={`関係:${r.relation}`} title="SPARQL に入れる" onName={() => insert(`関係:${r.relation}`)}
          sub={`${KIND_NAME[r.from]} → ${KIND_NAME[r.to]}${r.note ? `（${r.note}）` : ""}`} />
      ))}
      {examples.length ? <NavHead>例</NavHead> : null}
      {examples.map((x) => (
        <ExampleButton key={x.name} onClick={() => { st.sparql.value = x.text; st.mode.value = "sparql"; }}>{x.name}</ExampleButton>
      ))}
    </NavBox>
  );
}

/** かんたん集計（つながりで数える）: 起点の種類 → たどる関係 → 相手の種類。 */
export function LinkBuilder() {
  const p = st.linkPick.value;
  const list = st.tables.value;
  const kinds = useMemo(() => kindsIn(list), [list]);
  const steps = useMemo(() => (p.from ? stepsFrom(p.from, list) : []), [p.from, list]);
  const step = steps[p.step] ?? null;
  const text = p.from ? linkSparql(p.from, step, p.to) : "";
  useEffect(() => { if (text) st.sparql.value = text; }, [text]);
  const set = (patch: Partial<typeof p>) => { st.linkPick.value = { ...p, ...patch }; };
  return (
    <div className={BUILDER}>
      <div className={BUILDER_ROW}>
        <InlineField label="起点の種類">
          <NativeSelect size="sm" value={p.from} onChange={(e) => set({ from: e.target.value, step: -1, to: "" })}>
            <NativeSelectOption value="">（選ぶ）</NativeSelectOption>
            {kinds.map((k) => <NativeSelectOption key={k} value={k}>{KIND_NAME[k]}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <InlineField label="たどる関係">
          <NativeSelect size="sm" value={p.step} disabled={!p.from} onChange={(e) => {
            const i = Number(e.target.value);
            set({ step: i, to: steps[i]?.to ?? "" });
          }}>
            <NativeSelectOption value={-1}>（たどらない: 起点を並べる）</NativeSelectOption>
            {steps.map((s, i) => <NativeSelectOption key={i} value={i}>{stepLabel(s)}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <InlineField label="数える相手の種類">
          <NativeSelect size="sm" value={p.to} disabled={!step} onChange={(e) => set({ to: e.target.value })}>
            <NativeSelectOption value="">（どれでも）</NativeSelectOption>
            {kinds.map((k) => <NativeSelectOption key={k} value={k}>{KIND_NAME[k]}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      </div>
      {text ? <pre className={PREVIEW}>{text}</pre> : <Note>起点の種類を選ぶと、SPARQL がここにできる（「SPARQL」で書き足せる）。</Note>}
    </div>
  );
}

/** 2 点の間に、この名前の線がもうあるか。 */
function hasLink(a: string, b: string, label: string): boolean {
  const e = S.edges.get(a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  return Boolean(e && e.labels.has(label));
}

/**
 * SPARQL の結果をネットワーク図に: CONSTRUCT・DESCRIBE は 3 つ組の記録どうしを線に（関係の名前つき）、SELECT は選んだ行の記録を点に。
 * 図にない点は足し、名前は読んで埋める。戻り値は点の ID。
 */
export async function sparqlToGraph(r: st.Outcome, picked: number[]): Promise<string[]> {
  const ids: string[] = [];
  const nodes: any[] = [];
  const add = (kind: string, key: string) => { const n = nodeOf(kind, key); ids.push(n.id); nodes.push(n); return n; };
  if (r.triples) {
    const list = picked.length ? picked.map((i) => r.triples![i]) : r.triples;
    for (const [s, p, o] of list) {
      const a = recordOfTerm(s);
      if (!a) continue;
      const na = add(a.kind, a.key);
      if (p.t === "iri" && p.v === RDFS_LABEL && o.t === "literal") { if (!na.label) na.label = o.v; continue; }
      const b = recordOfTerm(o);
      if (!b) continue;
      const nb = add(b.kind, b.key);
      const label = p.t === "iri" ? compact(p.v).replace(/^関係:/, "") : p.v;
      if (!hasLink(na.id, nb.id, label)) link(na, nb, label); // 図にもうある線は数を増やさない（何度出しても同じ）
    }
  } else {
    for (const i of picked) for (const v of r.rows[i]) { const rec = recordOfCell(v); if (rec) add(rec.kind, rec.key); }
  }
  const unique = [...new Set(ids)];
  for (const n of nodes) S.hiddenKinds.delete(n.kind);
  for (const id of unique) { S.shown.add(id); S.hiddenNodes.delete(id); }
  const stubs = [...new Set(nodes.filter((n) => n.stub))];
  if (stubs.length) {
    try {
      await resolveStubs(stubs);
    } catch { /* 名前が読めなくても ID で出す */ }
  }
  return unique;
}
