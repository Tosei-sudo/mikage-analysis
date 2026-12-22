// 3D マップの標高: MIKAGE の設定ファイルの dem（クイック幾何補正と同じ標高サービス。ArcGIS のイメージサービス …/ImageServer）を
// 読むだけ。CLAUDE.md の「query とレイヤーの情報しか送らない」の例外（標高の読み取り）で、送るのはこのファイルの 2 つだけ:
//
// - exportImage（format=bsq・pixelType=F32）: 答えは float32 の値の並びと、値のある画素の印（1 画素 1 ビット）。
// - キャッシュされた標高サービス（LERC のタイル、Web メルカトル）は tile/{z}/{y}/{x}。exportImage では粗い値しか返さないため。
//
// どちらも 1 枚を 257 × 257 の格子（タイルの角から角まで。隣のタイルと縁の点を共有）で持ち、地面のタイルはそこから切り出す。
// 読めない所・値のない所は 0 m。読み方（直接か MIKAGE 経由か）は背景地図と同じ（map/base-way.ts）。ブラウザには残さない。
import type * as LercModule from "lerc";
import type { Way } from "../map/basemap";
import { WORLD } from "../map/world";
import { gunzip64 } from "../sql/load";
import { tileBox } from "./frame";

/** 標高 1 枚の、1 辺の区切りの数（点は +1）。 */
export const CELLS = 256;
const SIDE = CELLS + 1;
/** 読む段の上限（1 点が約 5 m。これより細かい標高は、地面の形の細かさを超える）。 */
const MOST_Z = 15;
/** 一度に読む枚数・覚えておく枚数（1 枚 264 kB）・続けて失敗したらやめる数。 */
const AT_ONCE = 6;
const KEEP = 80;
const GIVE_UP = 4;

/** 設定ファイルの dem。 */
export interface DemConfig {
  url: string;
  file: string;
  renderingRule: string;
  mosaicRule: string;
  token: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const jsonText = (v: unknown): string => (isObj(v) ? JSON.stringify(v) : typeof v === "string" ? v : "");

/** 設定ファイルの dem（MIKAGE の core/geo_fix.py の dem_settings_of と同じ決まり。書いていない・読めなければ null）。 */
export function demOf(raw: Record<string, unknown> | null | undefined): DemConfig | null {
  let v = raw?.dem;
  if (typeof v === "string") v = /^https?:\/\//i.test(v) ? { url: v } : { file: v };
  if (!isObj(v)) return null;
  const url = typeof v.url === "string" && /\/ImageServer\/?$/i.test(v.url.trim().split("?", 1)[0]) ? v.url.trim().split("?", 1)[0].replace(/\/+$/, "") : "";
  const file = typeof v.file === "string" ? v.file.trim() : "";
  if (!url && !file) return null;
  return {
    url, file, renderingRule: "renderingRule" in v ? jsonText(v.renderingRule) : '{"rasterFunction":"None"}', mosaicRule: jsonText(v.mosaicRule),
    token: typeof v.token === "string" ? v.token : "",
  };
}

/** 標高の読み先: タイル（Web メルカトルの普通の区切り）1 枚の 257 × 257 の値（北西の角から東へ、南へ）。そのタイルがなければ null。 */
export interface HeightSource {
  /** 読める段の上限。 */
  maxZ: number;
  /** 出典（サービスの著作権の文字）。 */
  credit: string;
  read(z: number, x: number, y: number): Promise<Float32Array | null>;
}

/** 1 画素が size m（Web メルカトル）のとき、それより粗くないはじめの段。 */
export const zoomFor = (size: number): number => Math.min(MOST_Z, Math.max(0, Math.ceil(Math.log2(WORLD / CELLS / Math.max(size, 0.01)) - 0.01)));

/** exportImage の答え（bsq）→ 値（印の立っていない画素は 0）。長さが合わなければ投げる。 */
export function readBsq(buf: ArrayBuffer, side: number): Float32Array {
  const n = side * side;
  const mask = Math.ceil(n / 8);
  if (buf.byteLength < n * 4) throw new Error(`標高の答えの大きさが違う（${buf.byteLength} バイト）`);
  const out = new Float32Array(buf.slice(0, n * 4));
  const bits = buf.byteLength >= n * 4 + mask ? new Uint8Array(buf, n * 4, mask) : null;
  for (let i = 0; i < n; i++) if ((bits && !(bits[i >> 3] & (0x80 >> (i & 7)))) || !usable(out[i])) out[i] = 0;
  return out;
}
/** 標高として使える値か（値なしの印の -9999・-3.4e38 などは使わない）。 */
const usable = (v: number): boolean => v > -9000 && v < 9000;

type Get = (url: string) => Promise<Response>;
const getter = (way: Way | undefined): Get => way?.load ?? ((u) => fetch(way?.via ? way.via(u) : u, { credentials: "omit" }));

interface ServiceInfo {
  pixelSizeX?: number;
  spatialReference?: { wkid?: number; latestWkid?: number };
  copyrightText?: string;
  singleFusedMapCache?: boolean;
  tileInfo?: { format?: string; rows?: number; cols?: number; origin?: { x: number; y: number }; spatialReference?: { wkid?: number; latestWkid?: number }; lods?: { level: number; resolution: number }[] };
  error?: { message?: string };
}

const MERCATOR = new Set([3857, 102100, 102113, 900913]);
const wkidOf = (sr: { wkid?: number; latestWkid?: number } | undefined): number => sr?.latestWkid ?? sr?.wkid ?? 0;

/** LERC のタイルで読めるキャッシュか（Web メルカトルの普通の区切り）。読める段の上限、読めなければ null。 */
export function lercTop(info: ServiceInfo): number | null {
  const t = info.tileInfo;
  if (!info.singleFusedMapCache || !t || !/^lerc/i.test(t.format ?? "") || !MERCATOR.has(wkidOf(t.spatialReference ?? info.spatialReference))) return null;
  const lods = (t.lods ?? []).filter((l) => Math.abs((l.resolution * CELLS * 2 ** l.level) / WORLD - 1) < 1e-3);
  if (t.cols !== CELLS || !lods.length || lods.length !== t.lods!.length || Math.abs((t.origin?.x ?? 0) + WORLD / 2) > 1) return null;
  return Math.min(MOST_Z, Math.max(...lods.map((l) => l.level)));
}

let lerc: Promise<typeof LercModule> | null = null;
/** LERC の読み取り（WebAssembly はページの中）。 */
function loadLerc(): Promise<typeof LercModule> {
  return (lerc ??= (async () => {
    const [m, packed] = await Promise.all([import("lerc"), import("virtual:lerc-wasm")]);
    const url = URL.createObjectURL(new Blob([await gunzip64(packed.default)], { type: "application/wasm" }));
    try {
      await m.load({ locateFile: () => url });
    } finally {
      URL.revokeObjectURL(url);
    }
    return m;
  })());
}

/** 標高サービスの読み先（サービスの情報を聞いてから）。 */
export async function imageServer(dem: DemConfig, way?: Way): Promise<HeightSource> {
  const get = getter(way);
  const signed = (q: Record<string, string>) => new URLSearchParams(dem.token ? { ...q, token: dem.token } : q).toString();
  const res = await get(`${dem.url}?${signed({ f: "json" })}`);
  const info = (await res.json().catch(() => null)) as ServiceInfo | null;
  if (!res.ok || !info || info.error) throw new Error(info?.error?.message || `標高サービスの情報を読めない（${res.status}）`);
  const credit = typeof info.copyrightText === "string" ? info.copyrightText : "";
  const top = lercTop(info);
  if (top !== null) {
    return {
      maxZ: top, credit,
      async read(z, x, y) {
        const [m, r] = await Promise.all([loadLerc(), get(`${dem.url}/tile/${z}/${y}/${x}?${signed({})}`)]);
        // キャッシュにないタイル（細かい段は陸の一部だけのことがある）
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`標高のタイルを読めない（${r.status}）`);
        const d = m.decode(await r.arrayBuffer());
        return onGrid(d.pixels[0] as ArrayLike<number>, d.width, d.height, d.mask);
      },
    };
  }
  const own = typeof info.pixelSizeX === "number" && info.pixelSizeX > 0 ? info.pixelSizeX : 30;
  // 度の座標系のサービスは画素の大きさも度（1° は約 111 km）
  const degrees = own < 0.5 && !MERCATOR.has(wkidOf(info.spatialReference));
  return {
    maxZ: zoomFor(degrees ? own * 111_320 : own), credit,
    async read(z, x, y) {
      const [w, s, e, n] = tileBox(z, x, y);
      // 画素の真ん中が格子の点に来るように、半画素だけ外へ
      const half = (e - w) / CELLS / 2;
      const r = await get(`${dem.url}/exportImage?${signed({
        bbox: [w - half, s - half, e + half, n + half].join(","), bboxSR: "3857", imageSR: "3857", size: `${SIDE},${SIDE}`,
        format: "bsq", pixelType: "F32", interpolation: "RSP_BilinearInterpolation",
        ...(dem.renderingRule ? { renderingRule: dem.renderingRule } : {}), ...(dem.mosaicRule ? { mosaicRule: dem.mosaicRule } : {}), f: "image",
      })}`);
      if (!r.ok) throw new Error(`標高を読めない（${r.status}）`);
      const buf = await r.arrayBuffer();
      if (buf.byteLength < SIDE * SIDE * 4) throw new Error(errorIn(buf) || `標高の答えの大きさが違う（${buf.byteLength} バイト）`);
      return readBsq(buf, SIDE);
    },
  };
}

/** 誤りの答え（JSON）の言葉。 */
function errorIn(buf: ArrayBuffer): string {
  try {
    return String((JSON.parse(new TextDecoder().decode(buf)) as { error?: { message?: string } }).error?.message ?? "");
  } catch {
    return "";
  }
}

/** LERC のタイル（257 × 257。256 × 256 のサービスは縁を延ばす）→ 257 × 257 の値。 */
export function onGrid(v: ArrayLike<number>, w: number, h: number, mask?: ArrayLike<number> | null): Float32Array {
  const out = new Float32Array(SIDE * SIDE);
  for (let j = 0; j < SIDE; j++) {
    for (let i = 0; i < SIDE; i++) {
      const k = Math.min(h - 1, j) * w + Math.min(w - 1, i);
      const z = v[k];
      out[j * SIDE + i] = (mask && !mask[k]) || !usable(z) ? 0 : z;
    }
  }
  return out;
}

/** 格子（1 辺 n 点）の中の値（x・y は点の番号。間は線形に）。 */
export function sample(v: Float32Array, n: number, x: number, y: number): number {
  const i = Math.max(0, Math.min(n - 2, Math.floor(x)));
  const j = Math.max(0, Math.min(n - 2, Math.floor(y)));
  const a = Math.max(0, Math.min(1, x - i));
  const b = Math.max(0, Math.min(1, y - j));
  const at = j * n + i;
  return (v[at] * (1 - a) + v[at + 1] * a) * (1 - b) + (v[at + n] * (1 - a) + v[at + n + 1] * a) * b;
}

/** 地面のタイル 1 枚の 1 辺の点の数。 */
export const N = 65;

/** 格子の中の高さ（描いている三角形の上。x・y は点の番号）。 */
export function heightIn(h: Float32Array, x: number, y: number): number {
  const M = N - 1;
  const i = Math.max(0, Math.min(M - 1, Math.floor(x)));
  const j = Math.max(0, Math.min(M - 1, Math.floor(y)));
  const [a, b, at] = [x - i, y - j, j * N + i];
  return a + b <= 1
    ? h[at] + a * (h[at + 1] - h[at]) + b * (h[at + N] - h[at])
    : h[at + N + 1] + (1 - a) * (h[at + N] - h[at + N + 1]) + (1 - b) * (h[at + 1] - h[at + N + 1]);
}

/** 標高の置き場: 地面のタイルの格子を、読んだ 1 枚から切り出す（標高の段より細かいタイルは、その間を線形に）。 */
export class Heights {
  private kept = new Map<string, Promise<Float32Array | null>>();
  private waiting: (() => void)[] = [];
  private busy = 0;
  private failed = 0;
  /** 読んだ枚数。 */
  reads = 0;

  /** say: 読めなかった理由（読めたら ""）。 */
  constructor(private source: HeightSource, private say: (problem: string) => void = () => {}) {}

  get credit(): string {
    return this.source.credit;
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    this.busy++;
    try {
      return await work();
    } finally {
      this.busy--;
      this.waiting.shift()?.();
    }
  }

  private one(z: number, x: number, y: number): Promise<Float32Array | null> {
    const key = `${z}/${x}/${y}`;
    let p = this.kept.get(key);
    if (p) {
      // 使った順に残す
      this.kept.delete(key);
      this.kept.set(key, p);
      return p;
    }
    if (this.failed >= GIVE_UP) return Promise.resolve(null);
    p = this.slot(() => this.source.read(z, x, y)).then((v) => {
      this.reads++;
      this.failed = 0;
      this.say("");
      return v;
    }, (e: Error) => {
      this.kept.delete(key);
      this.failed++;
      this.say(`標高の取得に失敗: ${e.message}`);
      return null;
    });
    this.kept.set(key, p);
    if (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value as string);
    return p;
  }

  /** 地面のタイル（z・x・y）の、1 辺 n 点の標高。 */
  async grid(z: number, x: number, y: number, n: number): Promise<Float32Array> {
    const out = new Float32Array(n * n);
    const step = Math.round(Math.log2(CELLS / (n - 1)));
    for (let Z = Math.min(this.source.maxZ, Math.max(0, z - step)); Z >= 0; Z--) {
      const over = z - Z;
      const v = await this.one(Z, x >> over, y >> over);
      if (!v) {
        // そのタイルがなければ粗い段で（読めなくなっているなら平ら）
        if (this.failed >= GIVE_UP) return out;
        continue;
      }
      const f = 2 ** over;
      const [ox, oy, d] = [((x % f) * CELLS) / f, ((y % f) * CELLS) / f, CELLS / f / (n - 1)];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out[j * n + i] = sample(v, SIDE, ox + i * d, oy + j * d);
      return out;
    }
    return out;
  }
}
