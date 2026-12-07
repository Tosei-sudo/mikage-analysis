// @ts-nocheck — data_network.html（QGIS_SKYWATCH）から移したコード。型は付けていない
import { GROUPS, KINDS, KIND_ORDER, STORE_LAST, STORE_OPTS, TABLES } from "../core/schema.js";
import { $, attr, el, fmt, isNum, isObj, loadJsonc, localTime, plain, store, text, withoutTokens } from "../core/util.js";
import { parseConfig } from "../core/config.js";
import { DATE_TYPES, fieldName, modal, serverRoot, showSignState, signIn, status } from "../core/esri.js";
import { mikage, mikageSettings } from "../core/mikage";
import licenses from "../../THIRD_PARTY_LICENSES?raw";
import { S, loadAll, loadDetails, loadKind, neighbors, note, preload, rowText, searchAll, srcsOf, startFrom } from "../core/data.js";
import { edgeText, expandView, fit, hideNode, loop, readColors, refresh, releaseFixed, resize, select, shapeSvg, switchEngine, underlying, viewEdge, viewNeighbors } from "../graph/graph.js";
import { eng, saveEngine } from "../graph/engine";
import { edgesCsv, graphPng, graphPptx, nodesCsv } from "./graph-export";
import { openIconDialog, kindColor } from "../icons/picker";
import { onIcons } from "../icons/prefs";
import { onImageReady } from "../icons/icons";
import { csvText } from "../sql/csv";
import { fileStamp, saveCsv } from "../export/save";

// ---------------------------------------------------------------- 左: 種類とまとめ方

export function renderLegend() {
  const nav = $("legend");
  const inView = new Map();
  const add = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  if (S.view) for (const v of S.view.nodes) {
    add(inView, v.kind, v.kindNode || v.group ? v.count : 1);
    if (v.merged && v.merged.length) add(inView, "obs", v.merged.length);
  }
  const known = new Map();
  for (const n of S.nodes.values()) if (S.shown.has(n.id)) add(known, n.kind, 1);
  const box = [el("h3", {}, "種類（押すと出す・隠す）", el("button", { type: "button", class: "small", id: "btnIcons", text: "アイコン…", title: "種類ごとに形・色・絵を変える", onclick: () => void openIconDialog() }))];
  for (const g of GROUPS) {
    const kinds = KIND_ORDER.filter((k) => KINDS[k].group === g.id);
    // 見出しの色は、まとまりの種類がみな同じ色のときだけ
    const same = new Set(kinds.map(kindColor)).size === 1;
    box.push(el("div", { class: "grpHead" }, same ? el("span", { style: `width:10px;height:10px;border-radius:2px;background:${kindColor(kinds[0])}` }) : null, g.label));
    for (const k of kinds) {
      const off = S.hiddenKinds.has(k);
      const n = inView.get(k) || 0, all = known.get(k) || 0;
      box.push(el("div", { class: `kindRow${off ? " off" : ""}`, role: "checkbox", "aria-checked": String(!off), tabindex: "0",
        title: off ? "隠している（押すと出す）" : "出している（押すと隠す）",
        onclick: () => toggleKind(k), onkeydown: (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggleKind(k); } } },
        shapeSvg(k), el("span", { text: KINDS[k].label }), el("span", { class: "cnt", text: off ? (all ? `隠す（${fmt(all)}）` : "隠す") : n || all ? fmt(n) : "" })));
    }
  }
  const opt = (key, label, title) => el("label", { class: "opt", title }, el("input", { type: "checkbox", checked: S.opts[key], onchange: (e) => { S.opts[key] = e.target.checked; refresh(0.4); } }), label);
  box.push(el("h3", { text: "まとめ方" }),
    opt("mergeObs", "観測記録をモノにまとめる", "同じモノの観測記録を、モノの 1 点にまとめる（記録の線はモノに付ける）"),
    el("label", { class: "opt", title: "1 つの点にだけつながる同じ種類の点が、この数以上あれば「観測記録 ×120」のように 1 点にまとめる（ダブルクリックでばらす）" },
      el("input", { type: "checkbox", checked: S.opts.groupLeaves, onchange: (e) => { S.opts.groupLeaves = e.target.checked; S.openGroups.clear(); refresh(0.4); } }),
      "端の点を", el("input", { type: "number", min: "2", max: "500", value: String(S.opts.groupMin), onchange: (e) => { S.opts.groupMin = Math.max(2, Math.min(500, Number(e.target.value) || 12)); S.openGroups.clear(); refresh(0.4); } }), "件からまとめる"),
    opt("isolated", "つながりのない点も出す", "線が 1 本もない点も出す"),
    opt("edgeLabels", "線の名前を出す", "拡大したとき、すべての線に関係の名前を出す（選んだ点の線はいつも出す）"));
  const find = el("input", { type: "search", placeholder: "名前で図の中を探す", value: navFind });
  const found = el("div", { class: "found" });
  const showFound = () => {
    navFind = find.value;
    found.replaceChildren();
    const q = plain(find.value);
    if (!q || !S.view) return;
    const hits = S.view.nodes.filter((v) => plain(`${v.label} ${v.sub || ""}`).includes(q)).slice(0, 30);
    if (!hits.length) found.append(el("div", { class: "note", style: "padding:2px 12px", text: "図の中にない（上の検索で表から探す）" }));
    for (const v of hits) found.append(el("button", { type: "button", title: v.sub || "", onclick: () => select(v.id, true) }, `${v.label}`, el("span", { class: "note", text: `（${KINDS[v.kind].label}）` })));
  };
  find.addEventListener("input", showFound);
  box.push(el("h3", { text: "図の中を探す" }), el("div", { class: "find" }, find), found);
  if (navFind) setTimeout(showFound);
  if (S.notes.length) {
    box.push(el("h3", {}, "お知らせ ", el("button", { type: "button", class: "small", text: "消す", onclick: () => { S.notes = []; renderLegend(); } })));
    box.push(el("div", { class: "notes" }, S.notes.slice(-30).map((n) => el("div", { class: n.level, text: n.msg }))));
  }
  nav.replaceChildren(...box);
}
export let navFind = "";
export function renderNotes() { if (S.cfg) renderLegend(); }
export async function toggleKind(k) {
  if (S.hiddenKinds.has(k)) {
    S.hiddenKinds.delete(k);
    if (S.cfg) await loadKind(k);
  } else S.hiddenKinds.add(k);
  refresh(0.4);
}
export function renderInfo() {
  const V = S.view;
  if (!S.cfg || !V) { $("info").textContent = ""; return; }
  const total = V.nodes.reduce((s, v) => s + (v.kindNode || v.group ? v.count : 1 + (v.merged ? v.merged.length : 0)), 0);
  $("info").textContent = `点 ${fmt(V.nodes.length)}（データ ${fmt(total)} 件）・線 ${fmt(V.edges.length)}　読み込んだ点 ${fmt(S.nodes.size)}`;
}

// ---------------------------------------------------------------- 右: 選んだ点

export function chip(kind, text2) {
  return el("span", { class: "chip" }, shapeSvg(kind), text2 || KINDS[kind].label);
}
export function attrValue(src, f, v) {
  if (v === null || v === undefined || v === "") return null;
  if (isNum(v) && DATE_TYPES.has(f.type)) return localTime(v);
  const s = String(v);
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}
export const SKIP_ATTRS = new Set(["shape", "shape_length", "shape_area", "shape.starea()", "shape.stlength()", "globalid"]);
/** 属性の行: [表, 項目, 列名, 値]（表ごとに 1 度）。 */
export function attrRows(rows) {
  const out = [];
  const seen = new Set();
  for (const { src, a } of rows) {
    if (seen.has(src)) continue;
    seen.add(src);
    const table = (src.info && src.info.name) || src.spec.t;
    for (const f of (src.info && src.info.fields) || []) {
      if (SKIP_ATTRS.has(f.name.toLowerCase()) || f.type === "esriFieldTypeGeometry") continue;
      const v = attrValue(src, f, attr(a, f.name));
      if (v === null) continue;
      out.push([table, f.alias && f.alias !== f.name ? f.alias : f.name, f.name, v]);
    }
  }
  return out;
}
export function attrTable(rows) {
  const t = el("table", { class: "attrs" });
  const list = attrRows(rows);
  const many = new Set(list.map((r) => r[0])).size > 1 || rows.length > 1;
  let last = null;
  for (const [table, label, name, v] of list) {
    if (many && table !== last) t.append(el("tr", { class: "tbl" }, el("th", { colspan: "2", text: table })));
    last = table;
    t.append(el("tr", {}, el("th", { text: label, title: name }), el("td", { text: v })));
  }
  return t;
}
/** 見出しの横の「CSV」ボタン。 */
const csvButton = (name, head, rows) => el("button", { type: "button", class: "small csv", text: "CSV", title: "この表を CSV で保存", onclick: () => saveCsv(`${name}_${fileStamp()}.csv`, csvText(head, rows())) });
export function nodeLink(id, extra) {
  const n = S.nodes.get(id) || (S.view && S.view.byId.get(id));
  const label = n ? n.label || n.key : id;
  return el("button", { type: "button", class: "link", title: n && n.sub ? n.sub : "", onclick: () => goTo(id) }, label, extra ? el("span", { class: "note", text: ` ${extra}` }) : null);
}
/** 点へ移る（図になければ出す）。 */
export function goTo(id) {
  if (S.view.byId.has(id)) { select(id, true); return; }
  const n = S.nodes.get(id);
  if (!n) return;
  S.shown.add(id);
  S.hiddenNodes.delete(id);
  if (S.hiddenKinds.has(n.kind)) S.hiddenKinds.delete(n.kind);
  for (const gid of S.view.nodes.filter((v) => v.group && v.group.ids.includes(id)).map((v) => v.id)) S.openGroups.add(gid);
  refresh(0.3);
  const vid = S.view.byId.has(id) ? id : (S.view.nodes.find((v) => v.merged && v.merged.includes(id)) || {}).id;
  if (vid) {
    if (!S.pos.get(vid) || Number.isNaN(S.pos.get(vid).x)) return;
    select(vid, true);
  }
}
export function linksSection(nodes) {
  const own = new Set(nodes.map((n) => n.id));
  const byKind = new Map();
  for (const n of nodes) {
    for (const key of S.adj.get(n.id) || []) {
      const e = S.edges.get(key);
      let other = e.a === n.id ? e.b : e.a;
      if (S.opts.mergeObs && S.nodes.get(other).kind === "obs") other = neighbors(other).find((x) => S.nodes.get(x).kind === "thing") || other;
      if (own.has(other)) continue;
      const o = S.nodes.get(other);
      if (!byKind.has(o.kind)) byKind.set(o.kind, new Map());
      const m = byKind.get(o.kind);
      const prev = m.get(other) || new Map();
      for (const [l, c] of e.labels) prev.set(l, (prev.get(l) || 0) + c);
      m.set(other, prev);
    }
  }
  if (!byKind.size) return el("p", { class: "note", text: "読み込んだ中では、ほかにつながりがない" });
  const box = el("div", { class: "links" });
  for (const k of KIND_ORDER) {
    const m = byKind.get(k);
    if (!m) continue;
    const items = [...m.entries()].sort((x, y) => (S.nodes.get(x[0]).label || "").localeCompare(S.nodes.get(y[0]).label || "", "ja"));
    const det = el("details", { open: items.length <= 8 });
    det.append(el("summary", {}, chip(k), el("span", { class: "cnt", text: ` ${fmt(items.length)}` }), S.hiddenKinds.has(k) ? el("span", { class: "note", text: "（隠している種類）" }) : null));
    for (const [id, labels] of items.slice(0, 300)) {
      const rel = [...labels.entries()].map(([l, c]) => (c > 1 ? `${l} ×${c}` : l)).join("・");
      det.append(el("div", { class: "lk" }, nodeLink(id), el("span", { class: "rel", text: rel })));
    }
    if (items.length > 300) det.append(el("div", { class: "note", text: `ほか ${fmt(items.length - 300)} 件` }));
    box.append(det);
  }
  return box;
}
export function renderDetail() {
  const box = $("detail");
  if (!S.cfg) { box.replaceChildren(); return; }
  if (S.path) return box.replaceChildren(...pathDetail());
  const v = S.sel && S.view && S.view.byId.get(S.sel);
  if (!v) return box.replaceChildren(...overviewDetail());
  const parts = [chip(v.kind, v.kindNode ? "種類" : null), el("h2", { text: v.label })];
  if (v.sub) parts.push(el("div", { class: "sub", text: v.sub }));
  if (v.kindNode) {
    parts.push(el("p", { class: "note", text: "表ごとにまとめた図。線の太さと名前が、表どうしのつながりの件数" }));
    const rows = viewNeighbors(v.id).map((id) => [id, viewEdge(v.id, id)]).sort((a, b) => b[1].n - a[1].n);
    parts.push(el("h3", { text: "つながる種類" }), el("div", { class: "links" }, rows.map(([id, e]) => el("div", { class: "lk" }, chip(S.view.byId.get(id).kind), el("span", { class: "rel", text: `${fmt(e.n)} 本（${edgeText(e)}）` })))));
    parts.push(el("div", { class: "bar" }, el("button", { type: "button", text: "この種類を隠す", onclick: () => hideNode(v.id) })));
    return box.replaceChildren(...parts);
  }
  if (v.group) {
    const parent = S.view.byId.get(v.group.parent);
    parts.push(el("p", { class: "note" }, `「${parent ? parent.label : ""}」にだけつながる${KINDS[v.kind].label}をまとめた点`));
    parts.push(el("div", { class: "bar" }, el("button", { type: "button", class: "primary", text: "ばらす", onclick: () => expandView(v) }), el("button", { type: "button", text: "隠す", onclick: () => hideNode(v.id) })));
    const list = v.group.ids.map((id) => S.nodes.get(id)).sort((a, b) => (a.label || "").localeCompare(b.label || "", "ja"));
    parts.push(el("h3", { text: `中身（${fmt(list.length)}）` }), el("div", { class: "links" }, list.slice(0, 300).map((n) => el("div", { class: "lk" }, nodeLink(n.id), el("span", { class: "rel", text: n.sub })))));
    return box.replaceChildren(...parts);
  }
  const n = v.node;
  const p = S.pos.get(v.id);
  const flags = [];
  if (S.starts.has(v.id)) flags.push("起点");
  if (n.stub) flags.push(n.missing ? "表にない ID" : "ID だけ（まだ読んでいない）");
  if (p && p.fx !== null) flags.push("固定");
  if (flags.length) parts.push(el("div", { class: "sub", text: flags.join("・") }));
  parts.push(el("div", { class: "bar" },
    el("button", { type: "button", class: "primary", text: n.queried ? "もう一度広げる" : "つながりを広げる", title: "ダブルクリック・Enter でも", onclick: () => { for (const x of underlying(v)) x.queried = false; expandView(v); } }),
    el("button", { type: "button", text: "隠す", title: "Delete でも", onclick: () => hideNode(v.id) }),
    p && p.fx !== null ? el("button", { type: "button", text: "固定を外す", onclick: () => { releaseFixed(p); renderDetail(); } }) : null));
  const more = underlying(v).flatMap((x) => x.more);
  if (more.length) parts.push(el("div", { class: "box warn", text: [...new Set(more)].join("。") }));
  if (v.merged && v.merged.length) {
    const recs = v.merged.map((id) => S.nodes.get(id)).sort((a, b) => (b.sub || "").localeCompare(a.sub || ""));
    const det = el("details", {}, el("summary", { text: `観測記録 ${fmt(recs.length)} 件をまとめて出している` }));
    for (const r of recs.slice(0, 200)) det.append(el("div", { class: "lk" }, el("span", { text: r.sub || r.label })));
    det.append(el("button", { type: "button", class: "small", text: "記録を分けて出す", onclick: () => { S.opts.mergeObs = false; refresh(0.4); } }));
    parts.push(el("div", { class: "links" }, det));
  }
  parts.push(el("h3", { text: "つながり" }), linksSection(underlying(v)));
  if (n.rows.length) parts.push(el("h3", {}, "属性", csvButton(`属性_${(v.label || "").slice(0, 30)}`, ["表", "項目", "列名", "値"], () => attrRows(n.rows.slice(0, 3)))), attrTable(n.rows.slice(0, 3)));
  const details = TABLES.filter((s) => s.detailOf && s.detailOf.kind === n.kind && srcsOf(s).length);
  if (details.length && !n.key.startsWith("oid:")) {
    const holder = el("div", {});
    const btn = el("button", { type: "button", class: "small", text: `${details.map((s) => s.detailOf.title).join("・")}を読む`, onclick: async () => {
      btn.disabled = true;
      const res = await loadDetails(n);
      holder.replaceChildren(...res.map(({ spec, src, rows, more: m }) => {
        const roles = spec.detailOf.show.filter((r) => fieldName(src, r));
        const heads = roles.map((r) => { const f = src.byLower.get(fieldName(src, r).toLowerCase()); return (f && f.alias) || r; });
        const head = el("h3", {}, `${spec.detailOf.title}（${fmt(rows.length)}${m ? "+" : ""}）`, rows.length ? csvButton(`${spec.detailOf.title}_${(v.label || "").slice(0, 30)}`, heads, () => rows.map((a) => roles.map((r) => rowText(src, a, r)))) : null);
        if (!rows.length) return el("div", {}, head, el("p", { class: "note", text: "なし" }));
        const t = el("table", { class: "detail" }, el("tr", {}, heads.map((h) => el("th", { text: h }))));
        for (const a of rows) t.append(el("tr", {}, roles.map((r) => el("td", { text: rowText(src, a, r) }))));
        return el("div", {}, head, t);
      }));
    } });
    parts.push(el("h3", { text: "記録" }), btn, holder);
  }
  box.replaceChildren(...parts);
}
export function pathDetail() {
  const ids = S.path;
  const parts = [el("h2", { text: `経路（${ids.length - 1} 本の線）` }), el("p", { class: "note", text: "いちばん少ない線でつながる道（図に出ている点の中で）" })];
  const box = el("div", { class: "links" });
  ids.forEach((id, i) => {
    const v = S.view.byId.get(id);
    box.append(el("div", { class: "lk" }, chip(v.kind, ""), el("button", { type: "button", class: "link", text: v.label, onclick: () => select(id, true) })));
    if (i < ids.length - 1) { const e = viewEdge(id, ids[i + 1]); box.append(el("div", { class: "lk" }, el("span", { class: "rel", style: "padding-left:18px", text: `↓ ${e ? edgeText(e) : ""}` }))); }
  });
  parts.push(box, el("div", { class: "bar" }, el("button", { type: "button", text: "経路を消す", onclick: () => { S.path = null; S.dirty = true; renderDetail(); } })));
  return parts;
}
export function overviewDetail() {
  return [
    el("h2", { text: "使い方" }),
    el("ul", { class: "keys" },
      el("li", {}, "点を押すと、属性とつながりの一覧"),
      el("li", {}, "ダブルクリック（", el("kbd", { text: "Enter" }), "）で、その点のつながりを読んで広げる。まとめた点はばらす"),
      el("li", {}, el("kbd", { text: "Shift" }), "＋クリックで、選んだ点からの経路"),
      el("li", {}, "ドラッグで点を固定・図を動かす。ホイールで拡大"),
      el("li", {}, el("kbd", { text: "Delete" }), "で選んだ点を隠す、", el("kbd", { text: "F" }), "で全体を表示")),
    el("h3", { text: "色と形" }),
    el("p", { class: "note", text: "色はまとまり（左の見出し）、形は種類。白抜きは ID だけの点（ほかの表から指されているが、行をまだ読んでいない）、破線は表にない ID。二重の線は、まとめた点" }),
    el("h3", { text: "線" }),
    el("p", { class: "note", text: "ID の列と紐付けの表だけで結ぶ（位置の重なりでは結ばない）。太い線は、同じ 2 点の間に何件も（出力履歴の日ごとなど）" }),
  ];
}

// ---------------------------------------------------------------- 上: 読み方・探す・保存

export function setMode(mode) {
  S.mode = mode;
  $("modeStart").classList.toggle("on", mode === "start");
  $("modeAll").classList.toggle("on", mode === "all");
  $("startTools").style.display = mode === "start" ? "contents" : "none";
  $("allTools").style.display = mode === "all" ? "contents" : "none";
  S.dirty = true;
}
$("modeStart").addEventListener("click", () => setMode("start"));
$("modeAll").addEventListener("click", () => setMode("all"));
$("btnLoadAll").addEventListener("click", async () => {
  if (S.busy) return;
  await loadAll();
  S.sel = null; S.path = null;
  refresh(true);
  S.autoFit = true;
});
$("graphEngine").value = eng.now;
$("graphEngine").addEventListener("change", (e) => { saveEngine(e.target.value); switchEngine(e.target.value); });
$("byKind").addEventListener("change", (e) => { S.byKind = e.target.checked; S.sel = null; S.path = null; refresh(true); S.autoFit = true; });
$("btnFit").addEventListener("click", () => fit());
$("btnClear").addEventListener("click", () => {
  S.shown.clear(); S.starts.clear(); S.hiddenNodes.clear(); S.openGroups.clear(); S.sel = null; S.path = null; S.pos.clear();
  for (const n of S.nodes.values()) n.queried = false;
  S.cam = { x: 0, y: 0, k: 1 };
  refresh(true);
});
// 保存のメニュー: 押したら閉じる
const saveMenu = $("saveMenu");
const saveAction = (fn) => async () => {
  saveMenu.open = false;
  try { await fn(); } catch (e) { status(`保存できない: ${e.message}`, "bad"); }
};
$("btnPng").addEventListener("click", saveAction(graphPng));
$("btnPptx").addEventListener("click", saveAction(graphPptx));
$("btnNodesCsv").addEventListener("click", saveAction(nodesCsv));
$("btnEdgesCsv").addEventListener("click", saveAction(edgesCsv));
document.addEventListener("click", (e) => { if (saveMenu.open && !saveMenu.contains(e.target)) saveMenu.open = false; });
// アイコンを変えたら図・凡例を描き直す（大きさが変わるので少し並べ直す）。画像が読めたら描き直す
onIcons(() => { if (S.view) refresh(0.1); else renderLegend(); S.dirty = true; });
onImageReady(() => { S.dirty = true; });
export const searchInput = $("search");
export let searchTimer = 0, hitList = [], hitCur = -1;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = searchInput.value;
  if (!q.trim()) { $("hits").classList.add("hidden"); return; }
  searchTimer = setTimeout(async () => {
    const token = ++S.searchToken;
    renderHits(null);
    const hits = await searchAll(q, token);
    if (token === S.searchToken) renderHits(hits);
  }, 300);
});
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!hitList.length) return;
    hitCur = (hitCur + (e.key === "ArrowDown" ? 1 : -1) + hitList.length) % hitList.length;
    renderHits(hitList, true);
  } else if (e.key === "Enter") {
    e.preventDefault();
    const n = hitList[Math.max(0, hitCur)];
    if (n) pickHit(n);
  } else if (e.key === "Escape") $("hits").classList.add("hidden");
});
searchInput.addEventListener("focus", () => { if (searchInput.value.trim() && hitList.length) $("hits").classList.remove("hidden"); });
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".searchBox")) $("hits").classList.add("hidden"); });
export function renderHits(hits, keepCur = false) {
  const box = $("hits");
  box.classList.remove("hidden");
  if (hits === null) { box.replaceChildren(el("div", { class: "empty", text: "探しています…" })); return; }
  hitList = hits;
  if (!keepCur) hitCur = hits.length ? 0 : -1;
  if (!hits.length) { box.replaceChildren(el("div", { class: "empty", text: "見つからない" })); return; }
  const parts = [];
  let last = null;
  const q = plain(searchInput.value);
  const score = (n) => { const t = plain(n.label || n.key); return t === q || plain(n.key) === q ? 0 : t.startsWith(q) ? 1 : 2; };
  const best = new Map();
  for (const n of hits) best.set(n.kind, Math.min(best.has(n.kind) ? best.get(n.kind) : 9, score(n)));
  hits.sort((a, b) => best.get(a.kind) - best.get(b.kind) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || score(a) - score(b));
  hits.forEach((n, i) => {
    if (n.kind !== last) { parts.push(el("h4", {}, chip(n.kind))); last = n.kind; }
    parts.push(el("button", { type: "button", class: i === hitCur ? "cur" : "", onclick: () => pickHit(n) }, el("span", { text: n.label || n.key }), el("small", { text: n.sub || "" })));
  });
  box.replaceChildren(...parts);
}
export async function pickHit(n) {
  $("hits").classList.add("hidden");
  if (S.hiddenKinds.has(n.kind)) S.hiddenKinds.delete(n.kind);
  await startFrom(n);
  S.autoFit = true;
}

// ---------------------------------------------------------------- 設定ファイル・はじめの画面

export async function openConfigText(src, name, remember = true) {
  let value;
  try { value = loadJsonc(src); } catch (e) { return status(`${name}: ${e.message}`, "bad"); }
  // 読み込み直し: 読んだ点・線は捨てる。
  Object.assign(S, { nodes: new Map(), edges: new Map(), adj: new Map(), seenRows: new Set(), rowNode: new Map(), shown: new Set(), starts: new Set(),
    hiddenNodes: new Set(), openGroups: new Set(), loadedAll: new Set(), areaByOid: new Map(), classByPath: new Map(), notes: [], pos: new Map(), sel: null, path: null });
  S.cfg = parseConfig(value);
  S.fileName = name;
  $("fileName").textContent = name;
  window.dispatchEvent(new CustomEvent("mikage:config"));
  for (const p of S.cfg.problems) note(p.level, p.text);
  if (remember) store.set(STORE_LAST, JSON.stringify({ name, at: Date.now(), config: withoutTokens(value) }));
  $("search").disabled = false;
  $("btnLoadAll").disabled = false;
  $("btnSignIn").disabled = false;
  refresh(true);
  await preload();
  const tables = [...S.cfg.srcs.values()].flat();
  status(`${name}: ${tables.length} 表を見つけ、基礎情報 ${fmt(S.nodes.size)} 件を読んだ`);
  refresh(true);
  $("search").focus();
}
/** MIKAGE から開いたとき: MIKAGE の設定ファイルで開く（ファイルを選ぶ・サインインのボタンは出さない）。MIKAGE から開いていなければ false。 */
export async function openFromMikage() {
  const m = await mikageSettings();
  if (!m) return false;
  mikage.on = true;
  mikage.name = m.name;
  $("btnSignIn").classList.add("hidden");
  document.querySelector('label[for="configInput"]').classList.add("hidden");
  showSignState();
  if (!m.config) {
    $("fileName").textContent = "MIKAGE（設定ファイルなし）";
    $("welcome").replaceChildren(el("div", { class: "page" }, el("h2", { text: "MIKAGE から開いた" }),
      el("p", { class: "help", text: `${m.problem || "MIKAGE に設定ファイルがない"}。MIKAGE で設定ファイルを読めたら、このページを読み込み直す（F5）` })));
    return true;
  }
  $("welcome").replaceChildren(el("div", { class: "page" }, el("h2", { text: "MIKAGE の設定ファイルを読んでいます…" })));
  await openConfigText(JSON.stringify(m.config), `MIKAGE: ${m.name}`, false);
  return true;
}
/** 「このツールについて」: 版・動き方・同梱したライブラリとライセンスの全文。 */
export function about() {
  modal("このツールについて", [
    el("p", {}, el("b", { text: "MIKAGE 統合データ分析" }), el("span", { class: "note", text: ` 版 ${__MIKAGE_ANALYSIS_VERSION__}` })),
    el("p", { class: "note", text: mikage.on
      ? "MIKAGE から開いている。設定ファイルは MIKAGE のもの、サーバーへの読み込みは MIKAGE を通す（読むだけ）。MIKAGE を閉じると読めなくなる"
      : "ファイルとして開いている。設定ファイルを選び、サーバーにはこのページからサインインして読む（読むだけ）" }),
    el("p", { class: "note", text: "読んだデータはこのページの中だけにあり、閉じると消える。残すときは「作業データを保存」。使い方は MIKAGE のヘルプ「データを分析する（統合データ分析）」" }),
    el("p", { text: "同梱したライブラリ: SQLite（@sqlite.org/sqlite-wasm）・Oxigraph・Preact・OpenLayers・ol-mapbox-style。ライセンスの全文:" }),
    el("pre", { class: "licenses", text: licenses }),
  ], [{ label: "閉じる", value: null }]);
}
export function welcome() {
  const last = (() => { try { return JSON.parse(store.get(STORE_LAST) || "null"); } catch (e) { return null; } })();
  $("welcome").replaceChildren(el("div", { class: "page" },
    el("h2", { text: "管理しているデータのつながりを図にする" }),
    el("p", { class: "help", text: "観測記録・モノ・分類・個体・共有の地域・建物・撮像依頼・画像・イベント・参考情報・組織・通報などの行を点に、ID の列と紐付けの表を線にして描く。テーブルは読むだけで、書き込まない。" }),
    el("ol", { class: "steps" },
      el("li", {}, "上の「設定ファイルを開く…」でプラグインの設定ファイル（config.json）を選ぶ（ここに落としてもよい）"),
      el("li", {}, "サインインを求められたら、ポータル（サーバー）のアカウントで入る"),
      el("li", {}, "「起点から」は、地域・組織・建物・モノ・依頼などを名前で探して、そこからつながりをたどる。「全部」は、期間の記録と基礎情報をまとめて読む"),
      el("li", {}, "点をダブルクリックすると、その点のつながりを読んで広げる")),
    el("div", { class: "drop", text: "設定ファイル（.json・.jsonc）をここに落とす" }),
    last && last.config ? el("p", {}, el("button", { type: "button", onclick: () => openConfigText(JSON.stringify(last.config), last.name, false) }, `前回の設定ファイル（${last.name}、${localTime(last.at)}）で開く`),
      el("span", { class: "note", text: " サインインはブラウザに控えないので、要ればサインインし直す" })) : null));
}
export function saveOpts() {
  store.set(STORE_OPTS, JSON.stringify({ opts: S.opts, hidden: [...S.hiddenKinds], mode: S.mode, steps: $("steps").value, period: $("period").value, cap: $("cap").value }));
}
export function loadOpts() {
  try {
    const o = JSON.parse(store.get(STORE_OPTS) || "null");
    if (!o) return;
    if (isObj(o.opts)) for (const k of Object.keys(S.opts)) if (typeof o.opts[k] === typeof S.opts[k]) S.opts[k] = o.opts[k];
    if (Array.isArray(o.hidden)) S.hiddenKinds = new Set(o.hidden.filter((k) => k in KINDS));
    for (const id of ["steps", "period", "cap"]) if (o[id] && [...$(id).options].some((x) => x.value === o[id])) $(id).value = o[id];
    if (o.mode === "all" || o.mode === "start") setMode(o.mode);
  } catch (e) { /* 既定のまま */ }
}
$("configInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) await openConfigText(await file.text(), file.name);
});
$("btnSignIn").addEventListener("click", async () => {
  const roots = [...new Set([...S.cfg.srcs.values()].flat().map((s) => serverRoot(s.url)))];
  for (const root of roots) await signIn(root, "", root);
});
document.addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", async (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  const file = e.dataTransfer.files[0];
  if (file) await openConfigText(await file.text(), file.name);
});
/** 画面を動かし始める（すべてのモジュールを読み終えてから呼ぶ） */
export function start() {
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", readColors);
  new ResizeObserver(resize).observe($("main"));
  readColors();
  switchEngine(eng.now);
  loadOpts();
  welcome();
  renderLegend();
  requestAnimationFrame(loop);
}
