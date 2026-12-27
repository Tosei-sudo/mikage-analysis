// 日次の計算の材料（src/daily/material.ts・material-json.ts）を MIKAGE（core/request/day_material.py）と比べる: 設定ファイルから
// 撮像依頼の保存先・画像カタログを選ぶところ、衛星・障害情報・雲量予報・別名の形、材料の文字と印。値は乱数で作る。
// 読んだ答え（reads）と計算の結果まで同じかは e2e（tests/e2e/daily-material.test.ts）が模擬サーバーで見る。
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../../src/core/data.js", () => ({ S: { cfg: null } })); // 画面を読まない（設定ファイルだけ使う）

import { parseConfig } from "../../src/core/config.js";
import { S } from "../../src/core/data.js";
import { MATERIAL_FILE, MATERIAL_KIND, MATERIAL_VERSION, type Material, SETTINGS_KEYS, catalogFor, imageCatalogs, materialSettings, materialText, outageJson, satelliteJson, stampOf, storeConfigs } from "../../src/daily/material";
import { cloudsJson } from "../../src/daily/material-json";
import { SatelliteNames } from "../../src/orbit/names";
import { Outage } from "../../src/orbit/outages";
import type { CloudForecasts } from "../../src/orbit/weather";
import { mikageDir, runPython } from "./py";
import { type Rng, satOf, satsOf } from "./request-cases";
import { rng } from "./request-run";

interface Py {
  configs: { stores: Record<string, unknown>[]; catalogs: Record<string, unknown>[]; of: unknown[]; settings: unknown }[];
  items: { sat: unknown; outages: unknown[]; clouds: unknown; names: string[][]; nameKinds?: string[][] }[];
  texts: [string, string][]; kind: string; version: number; file: string; keys: string[];
}

// ---- 設定ファイル ---------------------------------------------------------------------------------------------

// 2 つの保存先が同じ表を指す設定は比べない: ページは同じ URL を 1 つと数え、2 つ目の保存先の表をなしにする（MIKAGE は両方で読む）。
const table = (r: Rng, n: number, of = "C") => `https://gis.jp/arcgis/rest/services/${of}/${r.pick(["FeatureServer", "featureserver"])}/${n}${r.pick(["", "/", "?f=json", "/?token=1"])}`;
const maybe = (r: Rng, p: number, f: () => unknown) => (r.chance(p) ? f() : undefined);
const fieldsOf = (r: Rng, roles: string[]) => maybe(r, 0.4, () => Object.fromEntries(roles.filter(() => r.chance(0.4)).map((k) => [k, `X_${k.toUpperCase()}`])));

function configOf(r: Rng): Record<string, unknown> {
  const storeOf = (i: number) => { const at = (n: number) => table(r, n, `R${i}`); return {
    url: r.chance(0.93) ? at(0) : r.pick(["", "https://gis.jp/R", null]), label: r.pick([undefined, "", "第1", "第2"]), history: maybe(r, 0.8, () => at(1)), groups: maybe(r, 0.6, () => at(2)),
    shots: maybe(r, 0.7, () => at(22)), quotas: maybe(r, 0.6, () => at(23)), quotaShares: maybe(r, 0.5, () => at(58)),
    fields: fieldsOf(r, ["id", "name", "priority", "approvedBy"]), historyFields: fieldsOf(r, ["day", "requestId"]), shotFields: fieldsOf(r, ["shotId", "team"]), groupFields: fieldsOf(r, ["name", "parent"]),
    catalog: r.pick([undefined, "", "光学", "SAR", "ない"]), lookAheadDays: r.pick([undefined, 0, 3, 2.5, 16, null, "3", true]), sameGeometry: r.pick([undefined, true, false, null, "x"]),
  }; };
  const catalogOf = () => (r.chance(0.05) ? r.pick([null, "x"]) : {
    url: r.chance(0.92) ? r.pick([table(r, 5), "https://gis.jp/C/MapServer/3"]) : r.pick(["https://gis.jp/C/ImageServer", null]), label: r.pick([undefined, "", "光学", "SAR"]),
    mode: r.pick([undefined, "production", "training", "both", "練習"]), where: r.pick([undefined, "", "  ", " SENSOR = 'A' ", 3]), imageFiles: r.pick([undefined, true, true, false, "no"]),
    fields: r.chance(0.94) ? { id: "IMG_ID", source: r.pick(["PATH", ["PATH", "URL"], ["", 3], undefined, "PATH"]), acquired: r.pick(["ACQ", "", "取得", undefined]), sensor: "SENSOR", angle: r.pick(["ANGLE", 3]), registered: "REG" } : r.pick([null, "IMG_ID"]),
  });
  const raw: Record<string, unknown> = {
    requestStores: Array.from({ length: r.int(1, 3) }, (_, i) => storeOf(i)), imageCatalogs: Array.from({ length: r.int(0, 4) }, catalogOf), requestExports: [], cloudForecast: { url: "https://x.jp" },
    timeZones: maybe(r, 0.3, () => [{ url: "https://gis.jp", zone: "Asia/Tokyo" }]), signIn: [{ method: "token", token: "秘密" }], auditLog: { folder: "D:\\log" },
  };
  return JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
}

// ---- 衛星・障害情報・雲量・別名 ---------------------------------------------------------------------------------

const NOW = Date.parse("2026-12-01T00:00:00Z");
/** 障害情報 1 件（MIKAGE の Outage の項目名で）。 */
const outageData = (r: Rng, i: number) => ({
  id: `O${i}`, satellite: r.pick(["ALOS-4", "ALOS", ""]), start: NOW + r.int(-50, 50) * 3_600_000, sensor: r.pick(["", "PALSAR-3"]), mode: r.pick(["", "スポットライト"]), reason: r.pick(["", "故障"]),
  expected: r.pick([null, NOW + 86_400_000]), recovered: r.pick([null, NOW + 90_000_000]), stop: r.chance(0.5),
  closed: [[true, "right"], [true, "left"], [false, "right"], [false, "left"]].filter(() => r.chance(0.5)), max_off_nadir: r.pick([null, 30, 12.5]), max_per_day: r.pick([null, 2]),
  scenes_per_pass: r.pick([null, 1]), min_interval: r.pick([null, 90]), no_night: r.chance(0.3), other: r.pick(["", "その他"]), note: r.pick(["", "メモ"]), system: r.pick(["", "システムA"]),
  orders_per_day: r.pick([null, 3]), scenes_per_day: r.pick([null, 9]),
});
const outageOf = (d: ReturnType<typeof outageData>) => new Outage({
  ...d, closed: d.closed.map(([up, side]) => `${up},${side}`), maxOffNadir: d.max_off_nadir, maxPerDay: d.max_per_day, scenesPerPass: d.scenes_per_pass, minInterval: d.min_interval,
  noNight: d.no_night, ordersPerDay: d.orders_per_day, scenesPerDay: d.scenes_per_day,
});

function itemOf(r: Rng) {
  const sat = { ...(satsOf(r)[0] ?? satsOf(rng(1))[0]), primary: r.pick([null, true, false]), kind: r.pick([null, "SAR", "合成開口"]), maxSquint: r.pick([0, 20.5]), minSunElevation: r.pick([null, 5]) };
  const words = ["ALOS-4", "だいち4号", "ＡＬＯＳ４", "58000", "WV03", "worldview 3", ""];
  return {
    sat, outages: Array.from({ length: r.int(0, 4) }, (_, i) => outageData(r, i)), issued: r.pick([null, NOW]),
    clouds: Object.fromEntries(Array.from({ length: r.int(0, 3) }, (_, i) => [`${35 + i}.0,139.5`, { times: [NOW, NOW + 3_600_000, NOW + 7_200_000], cover: [r.pick([null, 12.5]), 0, 100] }])),
    names: Array.from({ length: r.int(0, 4) }, () => r.some(words)), kinds: Array.from({ length: r.int(0, 3) }, () => [r.pick(words), r.pick(["光学", "SAR", " "])]),
  };
}
const plainJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

describe.skipIf(!mikageDir())("日次の計算の材料（MIKAGE と同じ答え）", () => {
  const r = rng(909);
  const configs = Array.from({ length: 300 }, () => configOf(r));
  const items = Array.from({ length: 300 }, () => itemOf(r));
  const texts = [{ 名前: "あ\n\"い\"\\ 　😀", n: [1, 0.1, -2.5, 1e21, 123456789012], t: true, x: null }, { reads: { layers: [], answers: [{ op: "query" }] } }, ...configs.slice(0, 20)];
  let py: Py;
  beforeAll(() => { py = runPython<Py>("daily_material_py.py", { configs, items, texts })!; });

  it("撮像依頼の保存先・撮像済みを聞く画像カタログ・送る設定", () => {
    configs.forEach((raw, i) => {
      (S as { cfg: unknown }).cfg = parseConfig(structuredClone(raw));
      const at = JSON.stringify(raw), stores = storeConfigs(raw), catalogs = imageCatalogs(raw);
      const shape = (c: (typeof catalogs)[number] | null) => c && { label: c.label, url: c.url, where: c.where, fields: c.fields };
      expect(stores, at).toEqual(py.configs[i].stores);
      expect(catalogs.map(shape), at).toEqual(py.configs[i].catalogs);
      expect(stores.map((s) => shape(catalogFor(s, catalogs))), at).toEqual(py.configs[i].of);
      expect(materialSettings(raw), at).toEqual(py.configs[i].settings);
    });
    expect(py.configs.filter((c) => c.stores.length && c.catalogs.length).length).toBeGreaterThan(150);
  });

  it("衛星・障害情報・雲量予報・別名の形", () => {
    items.forEach((x, i) => {
      const at = `${i} ${JSON.stringify(x)}`, outages = x.outages.map(outageOf);
      const clouds = Object.assign(new Map(Object.entries(x.clouds).map(([k, v]) => [k, { times: v.times, cover: v.cover.map((c) => c ?? NaN) }])), { issued: x.issued ?? NaN }) as unknown as CloudForecasts;
      const names = SatelliteNames.of(x.names, x.kinds as [string, string][]);
      expect(plainJson(satelliteJson({ ...satOf(x.sat), outages })), at).toEqual(py.items[i].sat);
      expect(plainJson(outages.map(outageJson)), at).toEqual(py.items[i].outages);
      expect(plainJson(cloudsJson(clouds)), at).toEqual(py.items[i].clouds);
      expect(names.groups.map((g) => [...g].sort()), at).toEqual(py.items[i].names);
      expect(names.kinds.map((k) => [...k]), at).toEqual(py.items[i].nameKinds ?? []);
    });
  });

  it("材料の文字・印・種類・版", async () => {
    for (const [i, v] of texts.entries()) {
      const text = materialText(v as unknown as Material);
      expect([text, await stampOf(text)]).toEqual(py.texts[i]);
    }
    expect([MATERIAL_KIND, MATERIAL_VERSION, MATERIAL_FILE, SETTINGS_KEYS]).toEqual([py.kind, py.version, py.file, py.keys]);
  });
});
