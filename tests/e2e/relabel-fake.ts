// 「記録の付け直し」の窓口の模擬（data_manage/conditions・records・relabel_preview・relabel・進み具合・元に戻す）と、切り抜きの絵。
// 決まりそのものは QGIS_SKYWATCH のテストで確かめる。ここでは、ページが取り決めの形で頼み、答えを正しく出すことを見る。
import type { Page, Route } from "playwright";
import type { Change, Home } from "../../src/manage/api";
import type { ClassAsk, ClassPreview, Item, Line, RelabelAsk, RelabelPreview, Where, WordAsk } from "../../src/manage/relabel-api";
import { fetchAsPage } from "./reads";

const DAY = 86_400_000;
const NOW = Date.now();
/** 船の絵（向きと長さだけの作り物）。 */
const ship = (n: number, share: number): string => {
  const [w, h, turn] = [200 * share, 200 * share * 0.17, (n * 47) % 180];
  const boxes = n % 3 ? Array.from({ length: 24 }, (_, i) => `<rect x="${-w * 0.36 + (i % 12) * w * 0.06}" y="${-h * 0.36 + Math.floor(i / 12) * h * 0.38}" width="${w * 0.05}" height="${h * 0.32}" fill="${["#b8513f", "#3f6d98", "#c9c1ae", "#6f8a5e", "#d19a45"][(i * 7 + n) % 5]}"/>`).join("") : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="-100 -100 200 200"><rect x="-100" y="-100" width="200" height="200" fill="hsl(${195 + (n % 5) * 5} 38% ${17 + (n % 4) * 2}%)"/><g transform="rotate(${turn})"><path d="M${-w / 2} ${-h / 2}H${w * 0.38}L${w / 2} 0L${w * 0.38} ${h / 2}H${-w / 2}Z" fill="${n % 3 ? "#3a4d66" : "#7d4437"}"/>${boxes}<rect x="${-w * 0.47}" y="${-h * 0.4}" width="${w * 0.07}" height="${h * 0.8}" fill="#e8e8e4"/></g></svg>`;
};

export interface Asked { path: string; body: unknown }
/** cargo: 「船舶 > 貨物船」の ID。 */
export async function fakeRelabel(page: Page, cargo: string, count: number) {
  const asked: Asked[] = [];
  const chips: string[] = [];
  const state = { stale: false, over: false, gone: 0, change: null as Change | null, target: "", done: new Set<string>() };
  const things: Item[] = Array.from({ length: count }, (_, i) => {
    const time = NOW - ((i * 5) % 90) * DAY;
    return {
      id: `OB-${i + 1}`, name: i % 5 === 2 ? `第${i + 1}みなと丸` : "貨物船", kind: "船舶 > 貨物船", classId: cargo, member: i % 5 === 2, length: i === 7 ? null : 240 - i * 1.5, rows: 3 + (i % 9), last: time,
      record: i === 4 ? null : { id: `R-${i + 1}`, imageId: `IMG-${i + 1}`, imageName: `IMG_${i + 1}.tif`, imageFile: "", pixelX: null, pixelY: null, lon: 139.7 + i / 1000, lat: 35.4, time },
    };
  });
  /** 活動の付け直しで並べる記録（対象物ごとに 1 件）。 */
  const lines: Line[] = things.map(({ rows: _rows, ...t }, i) => ({
    ...t, id: `R-${i + 1}`, activity: ["停泊", "停泊", "沖待ち", ""][i % 4], area: ["東京湾", "伊勢湾", ""][i % 3], observer: ["佐藤", "鈴木"][i % 2], record: t.record ?? { id: `R-${i + 1}`, imageId: "", imageName: "", imageFile: "", pixelX: null, pixelY: null, lon: null, lat: null, time: t.last },
  }));
  const linesOf = (where: Where): Line[] => lines.filter((x) => (!where.classes || where.classes.includes(x.classId)) && (!where.records || where.records.includes(x.id)) && (!where.activities || where.activities.includes(x.activity)));
  const here = (where: Where): Item[] => things.filter((t, i) => !state.done.has(t.id) && (!where.records || where.records.includes(`R-${i + 1}`)) && (!where.classes || where.classes.includes(t.classId)) && (where.from === undefined || t.last! >= where.from) && (where.length?.min === undefined || (t.length ?? 0) >= where.length.min));
  const total = (list: Item[]) => list.reduce((n, t) => n + t.rows, 0);
  const wordPreview = (ask: WordAsk): RelabelPreview => {
    const chosen = lines.filter((x) => ask.records.includes(x.id));
    const list = chosen.filter((x) => x.activity !== ask.activity);
    return {
      kind: ask.kind, before: [...new Set(list.map((x) => x.activity || "記入なし"))], after: ask.activity || "記入なし", things: list.length, same: chosen.length - list.length, gone: 0,
      counts: [{ key: "records", label: "観測記録", rows: list.length, writable: true, why: "" }], total: list.length, unlisted: ask.activity === "停泊" ? [{ kind: "船舶 > 貨物船", rows: 2 }] : [],
      rules: { count: 1, list: [{ kind: "船舶", activities: "沖待ち", area: "", note: "" }], why: "" }, expect: `見た ${list.length}`,
    };
  };
  const previewOf = (ask: RelabelAsk): RelabelPreview => ("records" in ask ? wordPreview(ask) : classPreview(ask));
  const classPreview = (ask: ClassAsk): ClassPreview => {
    const chosen = things.filter((t) => ask.things.includes(t.id));
    const gone = Math.min(state.gone, chosen.length);
    const list = chosen.slice(gone);
    const known = list.filter((t) => t.member);
    const out = ask.rest === false ? known.length : list.length;
    const rows = total(list) + out;
    const after = ask.make ? `船舶 > ${ask.make.name}` : state.target;
    return {
      kind: ask.kind, before: ["船舶 > 貨物船"], after, things: list.length, same: 0, gone, counts: [{ key: "records", label: "観測記録", rows, writable: true, why: "" }], total: rows, deleted: 0,
      rest: { rows: out, from: NOW - 300 * DAY, to: NOW - 100 * DAY, forced: known.length, left: list.length - out }, individuals: { moved: known.length, names: known.map((t) => t.name), things: 0 }, mixed: [],
      made: ask.make ? { name: ask.make.name, from: "船舶 > 貨物船", activities: ["停泊", "航行"], plan: true } : null,
      rules: { count: 2, list: [{ kind: "船舶 > 貨物船", activities: "停泊", area: "東京湾", note: "" }, { kind: "船舶", activities: "*", area: "", note: "夜間だけ" }], why: "" }, expect: `見た ${rows}`,
    };
  };
  const answer = (r: Route, json: unknown) => r.fulfill({ json });
  const bodyOf = <T>(r: Route): T => JSON.parse(r.request().postData() ?? "null") as T;
  const on = (path: string, f: (r: Route) => Promise<void>) => page.route(new RegExp(`/data_manage/${path}(\\?|$)`), (r) => { asked.push({ path, body: r.request().postData() ? bodyOf(r) : null }); return f(r); });

  await page.route("**/data_manage/home", async (r) => {
    const v = (await (await fetchAsPage(r)).json()) as Home;
    await answer(r, { ...v, changes: state.change ? [state.change, ...v.changes] : v.changes, open: state.change && ["RUNNING", "UNDOING"].includes(state.change.state) ? state.change.id : v.open });
  });
  await on("conditions", (r) => answer(r, {
    areas: [{ id: "0", name: "伊勢湾", kind: "海域" }, { id: "1", name: "東京湾", kind: "海域" }], satellites: [{ name: "SAT-A", rows: 210 }, { name: "", rows: 4 }],
    observers: [{ name: "佐藤", rows: 120 }], confidences: [{ name: "確実", rows: 88 }, { name: "", rows: 3 }], most: 20_000, why: "",
  }));
  await on("records", (r) => {
    const { kind, where } = bodyOf<{ kind: string; where: Where }>(r);
    if (kind === "ACTIVITY_RELABEL") return answer(r, { found: { total: linesOf(where).length, over: false, records: linesOf(where) } });
    const list = here(where);
    return answer(r, { found: state.over ? { total: 45_210, over: true, things: [] } : { total: total(list), over: false, things: list } });
  });
  await on("relabel_preview", (r) => answer(r, { preview: previewOf(bodyOf<RelabelAsk>(r)) }));
  await on("relabel", (r) => {
    const ask = bodyOf<RelabelAsk & { reason: string }>(r);
    const p = previewOf(ask);
    if (state.stale) {
      state.stale = false;
      return answer(r, { preview: { ...p, total: p.total + 1, counts: [{ ...p.counts[0], rows: p.total + 1 }], expect: "新しい" }, changed: true });
    }
    state.change = {
      id: "DC-RELABEL", kind: ask.kind, state: "RUNNING", before: p.before, after: p.after, reason: ask.reason, rows: 0, total: p.total, back: null, by: "root", at: NOW, doneAt: null, undoneBy: "", undoneAt: null,
      running: true, problem: "", can: { resume: false, undo: false },
    };
    if ("records" in ask) for (const x of lines) { if (ask.records.includes(x.id)) x.activity = ask.activity; }
    else for (const id of ask.things) state.done.add(id);
    return answer(r, { change: state.change });
  });
  await on("progress", (r) => {
    const c = state.change!;
    state.change = c.state === "RUNNING" ? { ...c, state: "DONE", rows: c.total, doneAt: NOW, running: false, can: { resume: false, undo: true } } : { ...c, state: "UNDONE", back: null, running: false, undoneBy: "root", undoneAt: NOW };
    if (state.change.state === "UNDONE") state.done.clear();
    return answer(r, { change: state.change });
  });
  await on("change", (r) => answer(r, {
    change: {
      ...state.change!, counts: [{ key: "records", label: "観測記録", rows: state.change!.rows, writable: true, why: "" }], failed: [], relabel: state.change!.kind === "CLASS_RELABEL" ? { things: 3, moved: 1, made: true } : { things: 3, moved: 0, made: false },
      stay: state.change!.state === "UNDONE" && state.change!.kind === "CLASS_RELABEL" ? ["船舶 > コンテナ船"] : [], left: [{ table: "観測記録", id: "R-99", what: "IMG_99.tif の貨物船" }], leftCount: 1,
    },
  }));
  await on("undo", (r) => { state.change = { ...state.change!, state: "UNDOING", running: true, back: 0, can: { resume: false, undo: false } }; return answer(r, { change: state.change }); });

  await page.route("**/mikage/view/state*", async (r) => {
    const v = (await (await fetchAsPage(r)).json()) as { parts: Record<string, object> };
    await answer(r, { ...v, parts: { ...v.parts, obs_flow: { ...v.parts.obs_flow, ok: true, why: "", chips: true, chipsWhy: "" } } });
  });
  await page.route("**/mikage/view/obs_flow/chip*", (r) => {
    const q = new URL(r.request().url()).searchParams;
    chips.push(q.get("image")!);
    const n = Number(q.get("image")!.slice(4));
    if (n === 3) return r.fulfill({ status: 400, json: { error: { message: "画像のファイルなし" } } });
    return r.fulfill({ contentType: "image/svg+xml", body: ship(n, (240 - (n - 1) * 1.5) / Number(q.get("span"))) });
  });
  /** その窓口への頼みの中身。 */
  const bodies = <T>(path: string): T[] => asked.filter((a) => a.path === path).map((a) => a.body as T);
  return { state, chips, bodies, things };
}
