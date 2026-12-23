// @ts-nocheck — data_network.html（QGIS_SKYWATCH）から移したコード。型は付けていない
import { KINDS, KIND_HAS_TABLE, KIND_ORDER, TABLES } from "./schema.js";
import { attr, fmt, isNum, localTime, plain, quote, text, utcText } from "./util.js";
import { DATE_TYPES, NUMBER_TYPES, fieldName, fieldType, inClause, layerInfo, queryRows } from "./esri.js";
import { refresh, select } from "../graph/graph.js";
import { renderNotes } from "../ui/ui.js";
import { ROW_LEVEL, levelOfValues, nameByWords, usedAll } from "./classification";
import { cap as capSetting, period as periodSetting, progressText, steps as stepsSetting } from "../ui/graph/state";

// ---------------------------------------------------------------- 点と線

export const MASTER_CAP = 20000;      // 基礎情報の上限
export const EXPAND_CAP = 1000;       // 1 回広げるときの 1 表の上限
export const RESOLVE_CAP = 2000;      // ID だけの点の行を読む上限（種類ごと）
export const NODE_LIMIT = 10000;      // 図に出す点の上限
export const CHUNK = 100;             // IN (…) の値の数

export const S = {
  dirty: true, autoFit: false, searchToken: 0,
  cfg: null, fileName: "", mode: "start", busy: 0,
  nodes: new Map(), edges: new Map(), adj: new Map(),
  seenRows: new Set(), rowNode: new Map(), rowLevels: new Map(),
  shown: new Set(), starts: new Set(),
  hiddenKinds: new Set(KIND_ORDER.filter((k) => KINDS[k].hidden)),
  hiddenNodes: new Set(), openGroups: new Set(),
  opts: { mergeObs: true, groupLeaves: true, groupMin: 12, isolated: false, edgeLabels: false },
  byKind: false, loadedAll: new Set(),
  areaByOid: new Map(), classByPath: new Map(),
  notes: [],
  view: null, pos: new Map(), cam: { x: 0, y: 0, k: 1 },
  sel: null, hover: null, path: null,
};
export const nid = (kind, key) => `${kind}|${key}`;
export function note(level, msg) {
  if (S.notes.some((n) => n.msg === msg)) return;
  S.notes.push({ level, msg });
  renderNotes();
}
export function nodeOf(kind, key, hint) {
  const id = nid(kind, key);
  let n = S.nodes.get(id);
  if (!n) {
    n = { id, kind, key: String(key), label: "", sub: "", stub: KIND_HAS_TABLE.has(kind), rows: [], queried: false, more: [], missing: false };
    S.nodes.set(id, n);
  }
  if (hint && !n.label) n.label = hint;
  return n;
}
export function link(a, b, label) {
  if (!a || !b || a === b) return;
  const [x, y] = a.id < b.id ? [a, b] : [b, a];
  const key = `${x.id}\u0000${y.id}`;
  let e = S.edges.get(key);
  if (!e) {
    e = { key, a: x.id, b: y.id, labels: new Map(), n: 0 };
    S.edges.set(key, e);
    for (const id of [x.id, y.id]) { let s = S.adj.get(id); if (!s) S.adj.set(id, (s = new Set())); s.add(key); }
  }
  e.labels.set(label, (e.labels.get(label) || 0) + 1);
  e.n++;
}
export function neighbors(id) {
  const out = [];
  for (const key of S.adj.get(id) || []) { const e = S.edges.get(key); out.push(e.a === id ? e.b : e.a); }
  return out;
}
export const rowVal = (src, a, role) => { const f = fieldName(src, role); return f ? attr(a, f) : undefined; };
export function rowText(src, a, role) {
  const v = rowVal(src, a, role);
  if (v === null || v === undefined) return "";
  if (isNum(v) && DATE_TYPES.has(fieldType(src, role))) return localTime(v);
  return text(v);
}
export const PATH_SEP = /\s*>\s*/;
export const lastPart = (p) => p.split(PATH_SEP).pop();
export function parentPath(p) {
  const parts = p.split(PATH_SEP);
  return parts.length > 1 ? parts.slice(0, -1).join(" > ") : "";
}
export function classNode(path) {
  const p = path.split(PATH_SEP).join(" > ");
  const id = S.classByPath.get(p);
  if (id) return S.nodes.get(id);
  return nodeOf("class", `path:${p}`, lastPart(p));
}
export function targetOf(kind, v, by, hint) {
  if (by === "oid") {
    const id = S.areaByOid.get(String(v));
    return id ? S.nodes.get(id) : nodeOf(kind, `oid:${v}`, hint);
  }
  if (by === "path") return classNode(v);
  return nodeOf(kind, v, hint);
}
export function keyOfRow(spec, src, a) {
  let k = text(rowVal(src, a, spec.key));
  if (!k && spec.pathRole) { const p = text(rowVal(src, a, spec.pathRole)); if (p) k = `path:${p.split(PATH_SEP).join(" > ")}`; }
  if (!k && spec.oidKey) { const o = attr(a, src.oidField); if (o !== undefined && o !== null) k = `oid:${o}`; }
  return k;
}
export function labelOf(spec, src, a) {
  if (spec.pathRole) { const p = text(rowVal(src, a, spec.pathRole)); if (p) return lastPart(p); }
  for (const r of spec.label || []) { const t = rowText(src, a, r); if (t) return t; }
  return "";
}
export function subOf(spec, src, a) {
  if (spec.pathRole) return text(rowVal(src, a, spec.pathRole));
  return (spec.sub || []).map((r) => rowText(src, a, r)).filter(Boolean).filter((t, i, l) => l.indexOf(t) === i).join("・");
}
/** 図に読んだ表と機密区分（行の 1 件ごとの区分も見る）。 */
export const graphUsed = () => usedAll([...S.rowLevels].map(([src, values]) => new Map([[src.spec.t, levelOfValues(src.spec.t, [...values].map((v) => nameByWords(src.words, v)))]])));
/** 1 行を点と線に。 */
export function ingest(src, a) {
  const spec = src.spec;
  let levels = S.rowLevels.get(src);
  if (!levels) S.rowLevels.set(src, (levels = new Set()));
  levels.add(text(rowVal(src, a, ROW_LEVEL)));
  const oid = attr(a, src.oidField);
  const rk = `${src.url}#${oid}`;
  if (oid !== undefined && oid !== null) {
    if (S.seenRows.has(rk)) return S.rowNode.get(rk) || null;
    S.seenRows.add(rk);
  }
  let node = null;
  if (spec.kind) {
    const key = keyOfRow(spec, src, a);
    if (key) {
      node = nodeOf(spec.kind, key);
      S.rowNode.set(rk, node);
      if (node.stub) { node.label = labelOf(spec, src, a) || node.label || key; node.sub = subOf(spec, src, a); }
      node.stub = false;
      node.missing = false;
      if (node.rows.length < 30) node.rows.push({ src, a });
      if (spec.kind === "area" && oid !== undefined && oid !== null) S.areaByOid.set(String(oid), node.id);
      if (spec.pathRole) {
        const p = text(rowVal(src, a, spec.pathRole)).split(PATH_SEP).join(" > ");
        if (p) {
          const parent = parentPath(p);
          if (parent) link(node, classNode(parent), "上位");
        }
      }
      for (const r of spec.refs || []) refLinks(node, r, src, a);
    }
  }
  for (const e of spec.edges || []) edgeLinks(e, src, a);
  return node;
}
export function refLinks(node, r, src, a) {
  if (r.onlyIfEmpty && text(rowVal(src, a, r.onlyIfEmpty))) return;
  let raw = rowVal(src, a, r.role), by = r.by;
  if (text(raw) === "" && r.fallback) { raw = rowVal(src, a, r.fallback.role); by = r.fallback.by; }
  const vals = r.list ? text(raw).split(/[,、;\s]+/).filter(Boolean) : [text(raw)].filter(Boolean);
  const hint = r.hint ? text(rowVal(src, a, r.hint)) : "";
  for (const v of vals) link(node, targetOf(r.kind, v, by, hint), r.label);
}
export function edgeLinks(e, src, a) {
  const fromKey = text(rowVal(src, a, e.from[1]));
  if (!fromKey) return;
  if (e.skip) for (const [role, vals] of Object.entries(e.skip)) if (vals.includes(text(rowVal(src, a, role)))) return;
  let to;
  if (e.typed) {
    const kind = e.typed.types[text(rowVal(src, a, e.typed.type))];
    const item = text(rowVal(src, a, e.typed.item));
    if (!kind || !item) return;
    to = targetOf(kind, item, null, e.typed.hint ? text(rowVal(src, a, e.typed.hint)) : "");
  } else {
    const k = text(rowVal(src, a, e.to[1]));
    if (!k) return;
    to = targetOf(e.to[0], k, null, "");
  }
  const lab = e.labelRole ? text(rowVal(src, a, e.labelRole)) : "";
  link(nodeOf(e.from[0], fromKey), to, lab ? `${e.prefix || ""}${lab}` : e.label);
}

// ---------------------------------------------------------------- 読み込み

export const srcsOf = (spec) => (S.cfg && S.cfg.srcs.get(spec.t)) || [];
export async function fetchRows(src, where, cap, orderRole) {
  try {
    return { src, ...(await queryRows(src, where, cap, orderRole)) };
  } catch (e) {
    note("bad", `${src.spec.t}（${src.at}）: ${e.message}`);
    return { src, rows: [], more: false, failed: true };
  }
}
export function progress(msg) {
  progressText.value = msg || "";
}
export async function busy(label, fn) {
  S.busy++;
  progress(label);
  document.body.style.cursor = "progress";
  try { return await fn(); } finally {
    S.busy--;
    if (!S.busy) { progress(""); document.body.style.cursor = ""; }
  }
}
/** 期間・削除の where。 */
export function whereFor(spec, src, from) {
  const parts = [];
  const alive = spec.alive && fieldName(src, spec.alive);
  if (alive) parts.push(`${alive} IS NULL`);
  if (from) {
    const t = spec.time && fieldName(src, spec.time);
    const end = spec.ends && fieldName(src, spec.ends);
    if (t) parts.push(`${t} >= TIMESTAMP '${utcText(from)}'`);
    else if (end) parts.push(`(${end} >= TIMESTAMP '${utcText(from)}' OR ${end} IS NULL)`);
  }
  return parts.join(" AND ") || null;
}
/** 基礎情報（地域・カテゴリー・リスト・国・組織と紐付け・分類・個体・依頼グループ・衛星）を読む。 */
export async function preload() {
  const specs = TABLES.filter((s) => s.master && srcsOf(s).length);
  await busy("基礎情報を取得中…", async () => {
    await Promise.all(TABLES.flatMap((s) => srcsOf(s)).map(layerInfo));
    const results = await Promise.all(specs.map((spec) => Promise.all(srcsOf(spec).map((src) => fetchRows(src, null, MASTER_CAP)))));
    // 表の順に取り込む（地域の OBJECTID・分類のパスを先に知る）。
    specs.forEach((spec, i) => results[i].forEach((r) => {
      for (const a of r.rows) ingest(r.src, a);
      if (r.more) note("warn", `${KINDS[spec.kind] ? KINDS[spec.kind].label : spec.t}は ${fmt(MASTER_CAP)} 件まで取得（全 ${fmt(r.total)} 件）`);
      if (!r.failed && !r.more && !r.src.where) r.src.full = true;
    }));
  });
}
/** 「全部」: 期間の記録と基礎情報を読む。 */
export async function loadAll() {
  const days = Number(periodSetting.peek());
  const from = days ? Date.now() - days * 86400000 : null;
  const cap = Number(capSetting.peek());
  const specs = TABLES.filter((s) => !s.master && !s.linkedOnly && (s.kind || s.edges) && srcsOf(s).length && !(s.kind && S.hiddenKinds.has(s.kind)));
  await busy("取得中…", async () => {
    let done = 0;
    const results = await Promise.all(specs.map((spec) => Promise.all(srcsOf(spec).map(async (src) => {
      if (!(await layerInfo(src))) return null;
      const r = await fetchRows(src, whereFor(spec, src, from), cap, spec.time || spec.ends);
      progress(`取得中… ${++done} 表`);
      return r;
    }))));
    specs.forEach((spec, i) => results[i].forEach((r) => {
      if (!r) return;
      for (const a of r.rows) ingest(r.src, a);
      if (r.more) note("warn", `${spec.kind ? KINDS[spec.kind].label : TABLE_TITLE(spec)}は ${fmt(cap)} 件まで取得（${days ? "期間内" : "全"} ${fmt(r.total)} 件）。上限を上げるか、期間を短くして再取得`);
      if (spec.kind) S.loadedAll.add(spec.kind);
    }));
    for (const n of S.nodes.values()) S.shown.add(n.id);
    progress("ID のみの点の名前を取得中…");
    await resolveStubs([...S.nodes.values()].filter((n) => n.stub && !S.hiddenKinds.has(n.kind)));
  });
}
export const TABLE_TITLE = (spec) => ({ TBL_IMAGE_REVIEW: "画像の評価", TBL_REQUEST_HISTORY: "出力履歴", TBL_BUILDING_AREA_LINK: "建物と地名の紐付け",
  TBL_BUILDING_CHANGE: "建物の変更記録", TBL_EVENT_LINK: "イベントの紐付け", TBL_REFERENCE_LINK: "参考情報の紐付け" }[spec.t] || spec.t);
/** ID だけの点（ほかの表から指された点）の行を読む。 */
export async function resolveStubs(nodes) {
  const byKind = new Map();
  for (const n of nodes) {
    if (!n.stub || n.missing || n.key.startsWith("path:")) continue;
    if (!byKind.has(n.kind)) byKind.set(n.kind, []);
    byKind.get(n.kind).push(n);
  }
  for (const [kind, list] of byKind) {
    const specs = TABLES.filter((s) => s.kind === kind && srcsOf(s).length);
    if (!specs.length) continue;
    const want = list.slice(0, RESOLVE_CAP);
    if (list.length > RESOLVE_CAP) note("warn", `${KINDS[kind].label}は ${fmt(RESOLVE_CAP)} 件まで名前を取得（他は ID で表示）`);
    for (const spec of specs) for (const src of srcsOf(spec)) {
      if (src.full || !(await layerInfo(src))) continue;
      const byOid = want.filter((n) => n.stub && n.key.startsWith("oid:")).map((n) => n.key.slice(4));
      const byKey = want.filter((n) => n.stub && !n.key.startsWith("oid:")).map((n) => n.key);
      const keyField = fieldName(src, spec.key);
      const jobs = [];
      for (let i = 0; keyField && i < byKey.length; i += CHUNK) jobs.push(inClause(src, keyField, byKey.slice(i, i + CHUNK), NUMBER_TYPES.has(fieldType(src, spec.key))));
      for (let i = 0; i < byOid.length; i += CHUNK) jobs.push(inClause(src, src.oidField, byOid.slice(i, i + CHUNK), true));
      for (const w of jobs) {
        const r = await fetchRows(src, w, CHUNK * 4);
        for (const a of r.rows) ingest(src, a);
      }
    }
    for (const n of want) if (n.stub) n.missing = true;
  }
}
/** その種類の点を指す表と役割（広げるときに引く）。 */
export function relationsInto(kind) {
  const out = [];
  for (const spec of TABLES) {
    for (const r of spec.refs || []) {
      if (r.kind !== kind) continue;
      if (!r.list) out.push({ spec, role: r.role, by: r.by });
      if (r.fallback && r.fallback.by === "path") out.push({ spec, role: r.fallback.role, by: "path" });
    }
    for (const e of spec.edges || []) {
      if (e.from[0] === kind) out.push({ spec, role: e.from[1] });
      if (e.to && e.to[0] === kind) out.push({ spec, role: e.to[1] });
      if (e.typed) for (const [type, k] of Object.entries(e.typed.types)) if (k === kind) out.push({ spec, role: e.typed.item, type, typeRole: e.typed.type });
    }
  }
  return out;
}
export function relValue(n, rel) {
  if (rel.by === "oid") {
    if (n.key.startsWith("oid:")) return n.key.slice(4);
    for (const r of n.rows) { const o = attr(r.a, r.src.oidField); if (o !== undefined && o !== null) return String(o); }
    return null;
  }
  if (rel.by === "path") {
    if (n.key.startsWith("path:")) return n.key.slice(5);
    return n.sub || null;
  }
  return n.key.startsWith("oid:") || n.key.startsWith("path:") ? null : n.key;
}
/** 点のつながりを読み、隣の点を図に出す。図に足した点を返す。 */
export async function expand(nodes, cap = EXPAND_CAP) {
  nodes = nodes.filter((n) => n && !n.id.startsWith("g|"));
  await resolveStubs(nodes.filter((n) => n.stub));
  const todo = nodes.filter((n) => !n.queried);
  const byKind = new Map();
  for (const n of todo) { if (!byKind.has(n.kind)) byKind.set(n.kind, []); byKind.get(n.kind).push(n); }
  for (const [kind, list] of byKind) {
    for (const rel of relationsInto(kind)) {
      if (rel.spec.kind && S.hiddenKinds.has(rel.spec.kind)) continue;
      for (const src of srcsOf(rel.spec)) {
        if (src.full || !(await layerInfo(src))) continue;
        const f = fieldName(src, rel.role);
        if (!f) continue;
        const numeric = NUMBER_TYPES.has(fieldType(src, rel.role));
        const pairs = list.map((n) => [n, relValue(n, rel)]).filter(([, v]) => v !== null && v !== "");
        for (let i = 0; i < pairs.length; i += CHUNK) {
          const part = pairs.slice(i, i + CHUNK);
          let w = inClause(src, f, part.map(([, v]) => v), numeric);
          if (rel.type) { const tf = fieldName(src, rel.typeRole); if (!tf) continue; w = `${tf} = ${quote(rel.type)} AND ${w}`; }
          const alive = rel.spec.alive && fieldName(src, rel.spec.alive);
          if (alive) w = `${alive} IS NULL AND ${w}`;
          const r = await fetchRows(src, w, cap, rel.spec.time || rel.spec.ends);
          for (const a of r.rows) ingest(src, a);
          if (r.more) {
            const what = rel.spec.kind ? KINDS[rel.spec.kind].label : TABLE_TITLE(rel.spec);
            for (const [n] of part) n.more.push(`${what}は ${fmt(cap)} 件まで（全 ${fmt(r.total)} 件）`);
          }
        }
      }
    }
    for (const n of list) n.queried = true;
  }
  const added = [];
  for (const n of nodes) {
    S.shown.add(n.id);
    for (const id of neighbors(n.id)) if (!S.shown.has(id)) { S.shown.add(id); added.push(S.nodes.get(id)); }
  }
  await resolveStubs(added.filter((n) => n.stub && !S.hiddenKinds.has(n.kind)));
  return added;
}
/** 広げる。観測記録を対象物にまとめているときは、対象物から見つけた記録も同じ段で広げる（図では記録は対象物の 1 点なので）。 */
export async function expandStep(list) {
  let added = await expand(list);
  if (!S.opts.mergeObs) return added;
  const things = new Set(list.filter((n) => n.kind === "thing").map((n) => n.id));
  const own = new Set(added.filter((n) => n.kind === "obs" && neighbors(n.id).some((id) => things.has(id))));
  if (!own.size) return added;
  const more = await expand([...own]);
  return added.filter((n) => !own.has(n)).concat(more);
}
/** 起点からたどる（2 段目からは分類・カテゴリーなど多くにつながる点は広げない）。 */
export async function startFrom(node) {
  S.starts.add(node.id);
  S.shown.add(node.id);
  S.hiddenNodes.delete(node.id);
  const steps = Number(stepsSetting.peek());
  await busy(`「${node.label || node.key}」からつながりを取得中…`, async () => {
    let frontier = [node];
    for (let i = 0; i < steps && frontier.length; i++) {
      const list = i === 0 ? frontier : frontier.filter((n) => !KINDS[n.kind].hub && !S.hiddenKinds.has(n.kind));
      if (S.shown.size > NODE_LIMIT) { note("warn", `点が ${fmt(NODE_LIMIT)} を超えたため、つながりの取得を停止`); break; }
      progress(`「${node.label || node.key}」から ${i + 1} 段目を取得中…`);
      frontier = await expandStep(list);
    }
  });
  refresh(true);
  select(node.id);
}
/** 隠していた種類を出したとき: その種類の表を読む（全部なら期間で、起点からなら図の点につながる行）。 */
export async function loadKind(kind) {
  const specs = TABLES.filter((s) => s.kind === kind && srcsOf(s).length && !s.master);
  if (!specs.length || S.loadedAll.has(kind)) return;
  await busy(`${KINDS[kind].label}を取得中…`, async () => {
    if (S.mode === "all") {
      const days = Number(periodSetting.peek());
      const from = days ? Date.now() - days * 86400000 : null;
      const cap = Number(capSetting.peek());
      for (const spec of specs) for (const src of srcsOf(spec)) {
        if (!(await layerInfo(src))) continue;
        const r = await fetchRows(src, whereFor(spec, src, from), cap, spec.time || spec.ends);
        for (const a of r.rows) { const n = ingest(src, a); if (n) S.shown.add(n.id); }
        if (r.more) note("warn", `${KINDS[kind].label}は ${fmt(cap)} 件まで取得（全 ${fmt(r.total)} 件）`);
      }
      S.loadedAll.add(kind);
      for (const n of S.nodes.values()) if (n.kind === kind) S.shown.add(n.id);
    } else {
      // 図の点のうち、この種類の表が指す点を広げ直す。
      const targets = new Set(specs.flatMap((s) => (s.refs || []).map((r) => r.kind)));
      const nodes = [...S.shown].map((id) => S.nodes.get(id)).filter((n) => n && targets.has(n.kind));
      for (const n of nodes) n.queried = false;
      const keep = new Set(S.shown);
      await expand(nodes);
      // 広げ直しで出た点のうち、この種類だけ残す。
      for (const id of [...S.shown]) if (!keep.has(id) && S.nodes.get(id).kind !== kind) S.shown.delete(id);
    }
  });
}
/** 選んだ点の詳細の表（承認の記録・変更記録・可動部など）。 */
export async function loadDetails(node) {
  const out = [];
  for (const spec of TABLES.filter((s) => s.detailOf && s.detailOf.kind === node.kind)) {
    for (const src of srcsOf(spec)) {
      if (!(await layerInfo(src))) continue;
      const f = fieldName(src, spec.detailOf.role);
      if (!f || node.key.startsWith("oid:")) continue;
      const r = await fetchRows(src, inClause(src, f, [node.key], NUMBER_TYPES.has(fieldType(src, spec.detailOf.role))), 200, spec.detailOf.order);
      out.push({ spec, src, rows: r.rows, more: r.more });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 探す

/** 名前・ID で点を探す（基礎情報は読んだものから、ほかは表に問い合わせる）。 */
export async function searchAll(q, token) {
  const needle = plain(q);
  if (!needle) return [];
  const out = [];
  const perKind = new Map();
  const push = (n) => {
    if (!n) return;
    const c = perKind.get(n.kind) || 0;
    if (c >= 8 || out.includes(n)) return;
    perKind.set(n.kind, c + 1);
    out.push(n);
  };
  for (const n of S.nodes.values()) {
    if (n.stub) continue;
    const spec = TABLES.find((s) => s.kind === n.kind && s.master);
    if (!spec || !spec.search) continue;
    const r = n.rows[0];
    const hay = [n.label, n.sub, ...(r ? spec.search.map((role) => rowText(r.src, r.a, role)) : [])].map(plain).join("\u0000");
    if (hay.includes(needle)) push(n);
  }
  const like = q.trim().replace(/[%_]/g, "").toUpperCase();
  if (!like) return out;
  const specs = TABLES.filter((s) => s.search && !s.master && srcsOf(s).length);
  await Promise.all(specs.map(async (spec) => {
    for (const src of srcsOf(spec)) {
      if (!(await layerInfo(src))) continue;
      const fields = spec.search.map((r) => fieldName(src, r)).filter(Boolean);
      if (!fields.length) continue;
      let w = fields.map((f) => `UPPER(${f}) LIKE ${quote(`%${like}%`)}`).join(" OR ");
      const alive = spec.alive && fieldName(src, spec.alive);
      if (alive) w = `${alive} IS NULL AND (${w})`;
      const r = await fetchRows(src, w, spec.searchAs ? 60 : 8, spec.time || spec.ends);
      if (token !== S.searchToken) return;
      for (const a of r.rows) {
        const n = ingest(src, a);
        if (spec.searchAs === "thing" && n) {
          const t = neighbors(n.id).map((id) => S.nodes.get(id)).find((x) => x.kind === "thing");
          push(t || n);
        } else push(n);
      }
    }
  }));
  return out;
}

