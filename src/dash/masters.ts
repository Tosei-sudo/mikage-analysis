// MIKAGE の基礎情報（分類体系・分類の既知の個体・組織台帳と組織の紐付け・衛星カタログ・衛星名の対応表・衛星の障害情報）を
// 読む。MIKAGE の条件のパネル（分類のツリー・衛星）の木と「組織」に使う。表は設定ファイルにあるものだけ（なければ null: 木はデータの値だけで作る）。
// ArcGIS へは query だけ（SQL の画面と同じ読み方。5 分は覚えたものを使う）。
import { signal } from "@preact/signals-react";
import { S } from "../core/data.js";
import { SC } from "../core/schema.js";
import * as sql from "../ui/sql/state";
import { msOfText } from "../core/zone";
import { quoteName } from "../sql/text";
import {
  type OrgBook, type OrgLink, type Org, type SatOutage, type SatRow, type SatelliteMaster, type TaxClass, type TaxMember, type TaxonomyMaster,
  pathOf, satKindsOf, splitList, taxClassOf,
} from "./trees";

export type MasterKind = "taxonomy" | "satellite";

export interface MasterInfo {
  state: "idle" | "running" | "done" | "error";
  error?: string;
  /** 読めなかった表・ない表（木はデータの値だけで作る）の理由。 */
  note?: string;
}

export const taxonomy = signal<TaxonomyMaster | null>(null);
/** 組織台帳と紐付け（分類体系といっしょに読む。表がなければ null: 「組織」の行は出さない）。 */
export const orgs = signal<OrgBook | null>(null);
export const satellites = signal<SatelliteMaster | null>(null);
export const info = signal<Record<MasterKind, MasterInfo>>({ taxonomy: { state: "idle" }, satellite: { state: "idle" } });

const roles = SC.tables as Record<string, Record<string, string>>;

/** 設定ファイルの表（同じ種類の 1 つ目）と、役割 → 属性名。 */
function tableOf(kind: string): { name: string; col: (role: string) => string } | null {
  const t = sql.tables.peek().find((x) => x.kind === kind);
  if (!t) return null;
  return { name: t.name, col: (role) => t.roles[role] || roles[kind]?.[role] || role };
}

async function rows(kind: string, wanted: string[]): Promise<{ get: (row: unknown[], role: string) => unknown; rows: unknown[][] } | null> {
  const t = tableOf(kind);
  if (!t) return null;
  const a = await sql.query("sql", `SELECT * FROM ${quoteName(t.name)}`, {}, { force: true });
  const at = new Map(wanted.map((r) => [r, a.columns.findIndex((c) => c.toUpperCase() === t.col(r).toUpperCase())]));
  return { rows: a.rows as unknown[][], get: (row, role) => { const i = at.get(role) ?? -1; return i >= 0 ? row[i] : null; } };
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const msOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v;
  return msOfText(String(v));
};
const yes = (v: unknown) => v === 1 || v === true || v === "1" || /^(true|yes|はい|停止|○)$/i.test(text(v));

async function readTaxonomy(): Promise<{ master: TaxonomyMaster | null; note: string }> {
  const t = await rows("TBL_TAXONOMY", ["path", "id", "levels", "nameLabel", "order"]);
  if (!t) return { master: null, note: "設定ファイルに分類体系の表なし（データの値で木を作成）" };
  const classes = t.rows.map((r, i) => taxClassOf({ path: t.get(r, "path"), id: t.get(r, "id"), levels: t.get(r, "levels"), nameLabel: t.get(r, "nameLabel"), order: t.get(r, "order") }, i))
    .filter((c): c is TaxClass => Boolean(c));
  const members: TaxMember[] = [];
  const m = await rows("TBL_TAXONOMY_MEMBER", ["id", "path", "name", "aliases", "order"]).catch(() => null);
  m?.rows.forEach((r, i) => {
    const id = text(m.get(r, "id"));
    const name = text(m.get(r, "name"));
    if (!id || !name) return;
    const order = Number(m.get(r, "order"));
    members.push({ id, path: pathOf(text(m.get(r, "path"))), name, aliases: splitList(m.get(r, "aliases")), order: Number.isFinite(order) && m.get(r, "order") !== null ? order : i });
  });
  return { master: { classes, members }, note: "" };
}

/** 組織台帳と紐付け（どちらかがなければ null）。 */
async function readOrgs(): Promise<OrgBook | null> {
  const o = await rows("TBL_ORGANIZATION", ["id", "name", "kana", "alias", "parent", "active", "order"]);
  const l = o ? await rows("TBL_ORG_LINK", ["org", "type", "item", "start", "end"]) : null;
  if (!o || !l) return null;
  const list: Org[] = o.rows.map((r) => {
    const order = Number(o.get(r, "order"));
    const active = o.get(r, "active");
    return {
      id: text(o.get(r, "id")), name: text(o.get(r, "name")), kana: text(o.get(r, "kana")), aliases: splitList(o.get(r, "alias")), parent: text(o.get(r, "parent")),
      active: active === null || active === undefined || active === "" || Number(active) !== 0, order: o.get(r, "order") !== null && Number.isFinite(order) ? order : null,
    };
  }).filter((x) => x.id && x.name);
  const links: OrgLink[] = l.rows.map((r) => ({ org: text(l.get(r, "org")), type: text(l.get(r, "type")), item: text(l.get(r, "item")), start: msOf(l.get(r, "start")), end: msOf(l.get(r, "end")) }))
    .filter((x) => x.org && x.type && x.item);
  return { orgs: list, links };
}

async function readSatellites(): Promise<{ master: SatelliteMaster | null; note: string }> {
  const t = await rows("TBL_SATELLITE", ["name", "series", "kind", "system"]);
  if (!t) return { master: null, note: "設定ファイルに衛星カタログなし（データの値の一覧）" };
  const sats: SatRow[] = t.rows.map((r) => ({ name: text(t.get(r, "name")), series: text(t.get(r, "series")), kind: text(t.get(r, "kind")), system: text(t.get(r, "system")) }))
    .filter((s) => s.name);
  const a = await rows("TBL_SATELLITE_ALIAS", ["satellite", "alias"]).catch(() => null);
  const aliases = (a?.rows ?? []).map((r) => ({ name: text(a!.get(r, "satellite")), alias: text(a!.get(r, "alias")) })).filter((x) => x.name && x.alias);
  const o = await rows("TBL_SATELLITE_OUTAGE", ["satellite", "system", "reason", "stop", "start", "expected", "recovered"]).catch(() => null);
  const outages: SatOutage[] = (o?.rows ?? []).map((r) => ({
    satellite: text(o!.get(r, "satellite")), system: text(o!.get(r, "system")), reason: text(o!.get(r, "reason")), stop: yes(o!.get(r, "stop")),
    start: msOf(o!.get(r, "start")), expected: msOf(o!.get(r, "expected")), recovered: msOf(o!.get(r, "recovered")),
  })).filter((x) => x.satellite || x.system);
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  return { master: { sats, aliases, outages, kinds: satKindsOf(raw?.satelliteKinds) }, note: "" };
}

const running = new Map<MasterKind, Promise<void>>();

/** 基礎情報を読む（読んでいる最中なら、その終わりを待つ）。done は読み終えたとき（木を作り直す・選択の条件を作り直す）。 */
export function load(kinds: MasterKind[], done: () => void = () => {}): Promise<void> {
  const jobs = [...new Set(kinds)].map((k) => {
    const had = running.get(k);
    if (had) return had;
    info.value = { ...info.peek(), [k]: { state: "running" } };
    const job = (async () => {
      try {
        const r = k === "taxonomy" ? await readTaxonomy() : await readSatellites();
        if (k === "taxonomy") {
          taxonomy.value = r.master as TaxonomyMaster | null;
          // 組織は読めなくても木は出す（「組織」の行を出さないだけ）
          orgs.value = await readOrgs().catch(() => null);
        } else satellites.value = r.master as SatelliteMaster | null;
        info.value = { ...info.peek(), [k]: { state: "done", ...(r.note ? { note: r.note } : {}) } };
      } catch (e) {
        info.value = { ...info.peek(), [k]: { state: "error", error: (e as Error).message } };
      } finally {
        running.delete(k);
      }
    })();
    running.set(k, job);
    return job;
  });
  return Promise.all(jobs).then(() => done());
}

/** 選択の条件・上の欄の言葉に使う、今の基礎情報。 */
export const context = () => ({ taxonomy: taxonomy.peek(), satellites: satellites.peek(), orgs: orgs.peek() });
export type MasterContext = ReturnType<typeof context>;
