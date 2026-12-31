// 建物の立体: 数値から作る形（MIKAGE の core/building_shape.py と同じ答え。MIKAGE があれば同じ入力で両方を動かして比べる）、
// マルチパッチの読み方、場面の決め方（解体済み・箱・3D の表・面の種類）と変化の前後。
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Door, type Face, onWall, outlineRings, shapeKey, triangulate, triangulate3d, volumeFaces } from "../../src/b3d/shape";
import { binaryPatches, multipatchPolygons } from "../../src/b3d/patches";
import { meshOf } from "../../src/b3d/paint";
import { type Change, type LedgerBuilding, asOf, kindsOf, liftRoof, momentsOf, shownOf } from "../../src/b3d/scene";

type Case = { outer: number[][]; inners?: number[][][]; base?: number; eave: number; top: number; shape: string; direction?: number | null; doors?: Door[] };
const CASES: Case[] = [
  { outer: [[0, 0], [20, 0], [20, 10], [0, 10]], eave: 6, top: 9, shape: "gabled" },
  { outer: [[0, 0], [20, 0], [20, 10], [0, 10]], eave: 6, top: 9, shape: "gabled", direction: 0 },
  { outer: [[0, 0], [30, 0], [30, 12], [0, 12]], eave: 5, top: 9, shape: "hipped" },
  { outer: [[0, 0], [12, 0], [12, 12], [0, 12]], eave: 5, top: 9, shape: "pyramidal" },
  { outer: [[0, 0], [16, 0], [16, 8], [0, 8]], eave: 4, top: 6, shape: "skillion", direction: 90 },
  { outer: [[0, 0], [40, 0], [40, 20], [0, 20]], eave: 6, top: 12, shape: "round" },
  { outer: [[0, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20]], eave: 6, top: 9, shape: "gabled" },
  { outer: [[0, 0], [20, 0], [20, 20], [0, 20]], inners: [[[5, 5], [5, 15], [15, 15], [15, 5]]], eave: 6, top: 9, shape: "hipped" },
  { outer: [[0, 0], [20, 0], [20, 10], [0, 10]], eave: 8, top: 8, shape: "flat", doors: [{ id: "d1", edge: 0, t: 0.5, width: 4, bottom: 0, top: 3 }] },
  { outer: [[0, 0], [20, 0], [20, 10], [0, 10]], eave: 6, top: 9, shape: "gabled", direction: 90, doors: [{ id: "d2", edge: 1, t: 0.5, width: 3, bottom: 0, top: 8.5 }] },
];

const made = (c: Case) => volumeFaces(c.outer, c.inners ?? [], c.base ?? 0, c.eave, c.top, c.shape, c.direction ?? null, c.doors ?? []);
const round = (faces: Face[]) => faces.filter((f) => f.kind !== "opening").map((f) => ({ kind: f.kind, rings: f.rings.map((r) => r.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0))) }));

describe("数値から作る形", () => {
  it("屋根の形の名前", () => {
    expect(shapeKey("切妻")).toBe("gabled");
    expect(shapeKey("Hipped")).toBe("hipped");
    expect(shapeKey("")).toBeNull();
    expect(shapeKey("ドーム")).toBeNull();
  });
  it("切妻: 屋根 2 面・壁 4 面（妻は棟まで）・床", () => {
    const m = made(CASES[0]);
    expect(m.shape).toBe("gabled");
    expect(m.faces.map((f) => f.kind)).toEqual(["roof", "roof", "wall", "wall", "wall", "wall", "floor"]);
    expect(Math.max(...m.faces.flatMap((f) => f.rings.flat().map((p) => p[2])))).toBe(9);
    expect(m.lod).toBe(2);
  });
  it("中庭のある屋根は平ら・開口部は壁の穴と板（LOD3）", () => {
    expect(made(CASES[7]).shape).toBe("flat");
    expect(made(CASES[7]).notes).toEqual(["中庭のある屋根は平らとして作成"]);
    const d = made(CASES[8]);
    expect(d.lod).toBe(3);
    expect(d.faces.filter((f) => f.kind === "wall")[0].rings).toHaveLength(2);
    expect(d.faces.filter((f) => f.kind === "opening")).toHaveLength(1);
  });
  it("三角形に分ける（穴あり・3D の面）", () => {
    expect(triangulate([[0, 0], [10, 0], [10, 10], [0, 10]])).toHaveLength(2);
    expect(triangulate([[0, 0], [10, 0], [10, 10], [0, 10]], [[[3, 3], [3, 7], [7, 7], [7, 3]]])).toHaveLength(8);
    expect(triangulate3d([[[0, 0, 0], [10, 0, 0], [10, 0, 5], [0, 0, 5]]])).toHaveLength(2);
  });
  it("外形の向きと壁の上の開口部", () => {
    const [outer] = outlineRings([[[0, 0], [0, 10], [20, 10], [20, 0], [0, 0]]]);
    expect(outer).toEqual([[20, 0], [20, 10], [0, 10], [0, 0]]);
    expect(onWall(outer, [8, 0.2], [12, 0.2])).toEqual([3, 0.5, 4]);
    expect(onWall(outer, [8, 5], [12, 5])).toBeNull();
  });
  it("MIKAGE の building_shape.volume_faces と同じ面（MIKAGE があれば）", () => {
    const dir = process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH");
    const file = join(dir, "mikage", "core", "building_shape.py");
    if (!existsSync(file)) return;
    const py = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("bs", sys.argv[1]); m = importlib.util.module_from_spec(spec); sys.modules["bs"] = m; spec.loader.exec_module(m)
out = []
for c in json.load(sys.stdin):
    doors = [m.Door(d["id"], d["edge"], d["t"], d["width"], d["top"], d["bottom"]) for d in c.get("doors") or []]
    made = m.volume_faces(c["outer"], c.get("inners") or [], c.get("base") or 0.0, c["eave"], c["top"], c["shape"], c.get("direction"), doors)
    out.append({"shape": made.shape, "lod": made.lod, "faces": [{"kind": f["kind"], "rings": [[[round(v * 1e6) / 1e6 + 0.0 for v in p] for p in r] for r in f["rings"]]} for f in made.faces]})
print(json.dumps(out))
`;
    const r = spawnSync("python3", ["-c", py, file], { input: JSON.stringify(CASES), encoding: "utf-8" });
    expect(r.status, r.stderr).toBe(0);
    const want = JSON.parse(r.stdout) as { shape: string; lod: number; faces: unknown[] }[];
    CASES.forEach((c, i) => {
      const m = made(c);
      expect(m.shape, `${i}`).toBe(want[i].shape);
      expect(m.lod, `${i}`).toBe(want[i].lod);
      expect(round(m.faces), `${i}`).toEqual(want[i].faces);
    });
  });
});

describe("マルチパッチ", () => {
  it("rings: 同じ平面で中の輪は穴（扉）", async () => {
    const polys = await multipatchPolygons({ hasZ: true, rings: [
      [[0, 0, 0], [10, 0, 0], [10, 0, 8], [0, 0, 8], [0, 0, 0]],
      [[4, 0, 0.1], [6, 0, 0.1], [6, 0, 3], [4, 0, 3], [4, 0, 0.1]],
      [[0, 0, 8], [10, 0, 8], [10, 5, 8], [0, 5, 8], [0, 0, 8]],
    ] });
    expect(polys.map((p) => p.length)).toEqual([2, 1]);
  });
  it("parts: 三角形の帯・扇・外と内の輪", async () => {
    const polys = await multipatchPolygons({ parts: [
      { type: "esriPatchTypeTriangleStrip", coords: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]] },
      { type: "esriPatchTypeOuterRing", coords: [[0, 0, 1], [4, 0, 1], [4, 4, 1], [0, 4, 1]] },
      { type: "esriPatchTypeInnerRing", coords: [[1, 1, 1], [1, 2, 1], [2, 2, 1], [2, 1, 1]] },
    ] });
    expect(polys.map((p) => p.length)).toEqual([1, 1, 2]);
  });
  it("binaryPatches: シェイプのバイト列（zlib で縮めたものも）", async () => {
    const shape = (pts: number[][]) => {
      const n = pts.length;
      const buf = new ArrayBuffer(44 + 8 + 16 * n + 16 + 8 * n);
      const v = new DataView(buf);
      v.setUint32(0, 54 | 0x80000000, true);
      v.setUint32(36, 1, true);
      v.setUint32(40, n, true);
      v.setUint32(44, 0, true);
      v.setUint32(48, 6, true); // 三角形
      pts.forEach((p, i) => { v.setFloat64(52 + 16 * i, p[0], true); v.setFloat64(60 + 16 * i, p[1], true); });
      pts.forEach((p, i) => v.setFloat64(52 + 16 * n + 16 + 8 * i, p[2], true));
      return new Uint8Array(buf);
    };
    const raw = shape([[0, 0, 0], [5, 0, 0], [5, 0, 5], [0, 0, 0], [5, 0, 5], [0, 0, 5]]);
    const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
    const parts = await binaryPatches(b64(raw));
    expect(parts).toHaveLength(1);
    expect(parts[0].points[2]).toEqual([5, 0, 5]);
    const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const head = new Uint8Array(12 + packed.length);
    const hv = new DataView(head.buffer);
    hv.setUint32(0, 0x00800000 | 54, true);
    hv.setUint32(4, raw.length, true);
    hv.setUint32(8, packed.length, true);
    head.set(packed, 12);
    const polys = await multipatchPolygons({ binaryPatches: [b64(head)] }, (x, y) => [x * 2, y * 2]);
    expect(polys).toHaveLength(2);
    expect(polys[0][0][1]).toEqual([10, 0, 0]);
    expect(await binaryPatches("@@@")).toEqual([]);
  });
});

const ring = (x0: number, y0: number, x1: number, y1: number): [number, number][] => {
  const k = 111320 * Math.cos((35.3 * Math.PI) / 180);
  const at = (x: number, y: number): [number, number] => [139.75 + x / k, 35.3 + y / 110574];
  return [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
};
const ledger = (over: Partial<LedgerBuilding> = {}): LedgerBuilding => ({
  id: "B1", name: "倉庫", state: "使用中", height: 10, eave: 9, levels: null, roofShape: "切妻", roofDirection: null, rings: [ring(-20, -10, 20, 10)], ...over,
});

describe("場面の決め方", () => {
  const origin: [number, number] = [139.75, 35.3];
  it("屋根の形があれば数値から・なければ箱・高さも形もなければ出さない・解体済みは出さない", () => {
    expect(shownOf(ledger(), [], [], origin).from).toBe("数値から作成（屋根の形と高さ）");
    expect(shownOf(ledger(), [], [], origin).top).toBe(10);
    const box = shownOf(ledger({ roofShape: "" }), [], [], origin);
    expect(box.from).toBe("箱（外形と高さ）");
    expect(box.faces.every((f) => f.kind !== "floor")).toBe(true);
    expect(shownOf(ledger({ roofShape: "", height: null }), [], [], origin).faces).toEqual([]);
    expect(shownOf(ledger({ state: "解体済み" }), [], [], origin).from).toBe("なし（解体済み）");
  });
  it("3D の表の行（いちばん詳しいもの）を足元からの高さで。面の種類は向きと位置で", () => {
    const wall = [[[0, 0, 3], [10, 0, 3], [10, 0, 18], [0, 0, 18]]] as [number, number, number][][];
    const roof = [[[0, 0, 18], [10, 0, 18], [10, 5, 18], [0, 5, 18]]] as [number, number, number][][];
    const s = shownOf(ledger({ roofShape: "", height: 15 }), [
      { building: "B1", lod: 1, base: 3, source: "OSM", polygons: [roof] },
      { building: "B1", lod: 3, base: 3, source: "PLATEAU", polygons: [wall, roof] },
    ], [], origin);
    expect(s.from).toBe("3D の表（PLATEAU）");
    expect(s.lod).toBe(3);
    expect(s.top).toBe(15);
    expect(s.faces.map((f) => f.kind)).toEqual(["wall", "roof"]);
    expect(kindsOf([[[[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]]], [[[0, 0, 5], [4, 0, 5], [4, 4, 5], [0, 4, 5]]], [[[1, 1, 3], [2, 1, 3], [2, 2, 3], [1, 2, 3]]]]))
      .toEqual(["floor", "roof", "floor"]);
  });
  it("三角形の多い 3D の行（LOD3 の 5 万枚）も形にする（引数の数の上限に当たらない）", () => {
    const n = 50_000;
    const polygons = Array.from({ length: n }, (_, i): [number, number, number][][] => {
      const [x, y, z] = [(i % 200) * 0.2, (Math.floor(i / 200) % 50) * 0.4, 3 + Math.floor(i / 10_000) * 3];
      return [[[x, y, z], [x + 0.2, y, z], i % 3 ? [x, y, z + 3] : [x, y + 0.4, z]]];
    });
    for (const source of ["PLATEAU", "MIKAGE（数値から）"]) {
      const s = shownOf(ledger({ roofShape: "", height: 30 }), [{ building: "B1", lod: 3, base: 3, source, polygons }], [], origin);
      expect(s.faces).toHaveLength(n);
      const m = meshOf(s);
      expect([m.kind.length, m.at.length]).toEqual([n * 3, n * 9]);
      expect(new Set(m.kind).size).toBeGreaterThan(1);
    }
    expect(shownOf(ledger({ height: null }), [{ building: "B1", lod: 3, base: 3, source: "PLATEAU", polygons }], [], origin).top).toBe(15);
  });
  it("MIKAGE が数値から作った 3D の行は屋根を台帳の高さへ", () => {
    const polys = [[[[0, 0, 0], [10, 0, 0], [10, 0, 8], [0, 0, 8]]], [[[0, 0, 8], [10, 0, 8], [10, 5, 8], [0, 5, 8]]]] as [number, number, number][][][];
    const lifted = liftRoof(polys, 0, 12);
    expect(Math.max(...lifted.flat(2).map((p) => p[2]))).toBe(12);
    expect(liftRoof(polys, 0, 8.01)).toBe(polys);
  });
  it("変化の前後: 同じ保存はまとめ、あとの変更を前の値に戻す。あとで足した建物は前にない", () => {
    const ch: Change[] = [
      { field: "HEIGHT_M", old: "9", now: "12", at: 1000, source: "画像の影から", image: "IMG1", rings: [] },
      { field: "ROOF_SHAPE", old: "", now: "切妻", at: 1500, source: "", image: "", rings: [] },
      { field: "BUILDING_STATE", old: "建設中", now: "使用中", at: 500000, source: "", image: "", rings: [] },
      { field: "NOTE", old: "", now: "メモ", at: 900000, source: "", image: "", rings: [] },
    ];
    const ms = momentsOf(ch);
    expect(ms.map((m) => [m.at, m.until, m.what])).toEqual([[1000, 1500, ["高さ 9 → 12", "屋根の形 なし → 切妻"]], [500000, 500000, ["状態 建設中 → 使用中"]]]);
    const b = ledger({ height: 12 });
    expect(asOf(b, ch, 999)).toMatchObject({ height: 9, roofShape: "", state: "建設中" });
    expect(asOf(b, ch, 1500)).toMatchObject({ height: 12, roofShape: "切妻", state: "建設中" });
    expect(asOf(b, [{ field: "ADDED", old: "", now: "", at: 10, source: "", image: "", rings: [] }], 5)).toBeNull();
  });
});
