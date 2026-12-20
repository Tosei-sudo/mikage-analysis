// どの衛星（つまりどのシステム）が依頼を撮れるか、依頼が何シーン要るか（MIKAGE の mikage/core/request/route.py を移したもの）。
// 衛星のシステムは、衛星カタログの system があればそれ、なければ requestExports のシステムの series と satellites。DOM なし。
import { type ImagingRequest, bboxOf, inRings } from "./model";
import { ANY_KIND, type SatelliteSpec, plain } from "./plan";
import { radians } from "./py";
import type { ExportSystem } from "./systems";

function named(names: readonly string[], ...values: (string | null | undefined)[]): boolean {
  const wanted = new Set(names.map(plain).filter(Boolean));
  return values.some((v) => plain(v) && wanted.has(plain(v)));
}

/** 衛星が属するシステム（カタログの system、なければシステムのシリーズと名前）。 */
export function systemOfSatellite(sat: SatelliteSpec, systems: readonly ExportSystem[]): ExportSystem | null {
  const own = sat.system;
  if (own) return systems.find((s) => plain(s.system) === plain(own)) ?? null;
  for (const s of systems) {
    if (s.kinds.length && !named(s.kinds, sat.kindName)) continue;
    if (named(s.satellites, sat.name, sat.id, ...(sat.aliases ?? [])) || named(s.series, sat.series)) return s;
  }
  return null;
}

/** 衛星（モード）が依頼を撮れない理由。撮れるなら null。 */
export function whyNot(req: ImagingRequest, sat: SatelliteSpec): string | null {
  if (req.kind && req.kind !== ANY_KIND && plain(req.kind) !== plain(sat.kindName)) return "種別";
  if (req.satellites.length && !named(req.satellites, sat.name, sat.id, ...(sat.aliases ?? []))) return "衛星";
  if (req.series.length && !named(req.series, sat.series)) return "シリーズ";
  if (req.modes.length && !named(req.modes, sat.mode, sat.sensor, `${sat.sensor || ""}${sat.mode || ""}`)) return "モード";
  if (req.offNadirMax !== null && req.offNadirMax < sat.minOffNadir) return "オフナディア角";
  if (req.offNadirMin !== null && req.offNadirMin > sat.maxOffNadir) return "オフナディア角";
  if ((req.lookSide === "右" && sat.lookSide === "left") || (req.lookSide === "左" && sat.lookSide === "right")) return "観測方向";
  if (req.resolution !== null && sat.resolution != null && sat.resolution > req.resolution) return "分解能";
  if (req.timeOfDay === "夜" && sat.daylight) return "時間帯";
  return null;
}

/** 依頼を撮れる衛星（モード）。 */
export const fitting = (req: ImagingRequest, sats: readonly SatelliteSpec[]): SatelliteSpec[] => sats.filter((s) => whyNot(req, s) === null);

/**
 * 依頼が要るシーン: 点は 1。範囲は、箱にシーンの格子を重ねて範囲がかかるます（真ん中と四隅で試す）の数、少なくとも 1。
 */
export function scenesOf(req: ImagingRequest, acrossKm: number, alongKm: number): number {
  if (req.shapeKind === "点" || !req.rings.length) return 1;
  const box = bboxOf(req.rings);
  if (box === null) return 1;
  const [w, s, e, n] = box;
  const lat = (s + n) / 2;
  const kmLon = 111.32 * Math.max(0.01, Math.cos(radians(lat)));
  const kmLat = 110.574;
  const widthKm = (e - w) * kmLon;
  const heightKm = (n - s) * kmLat;
  const across = Math.max(0.1, acrossKm);
  const along = Math.max(0.1, alongKm);
  const cols = Math.max(1, Math.ceil(widthKm / across - 1e-9));
  const rows = Math.max(1, Math.ceil(heightKm / along - 1e-9));
  if (cols * rows === 1) return 1;
  if (cols * rows > 10000) return cols * rows;
  const dx = (e - w) / cols;
  const dy = (n - s) / rows;
  let count = 0;
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x0 = w + i * dx;
      const y0 = s + j * dy;
      const probes = [[x0 + dx / 2, y0 + dy / 2], [x0, y0], [x0 + dx, y0], [x0, y0 + dy], [x0 + dx, y0 + dy]];
      if (probes.some(([x, y]) => inRings(req.rings, x, y))
        || req.rings.some((r) => r.some((p) => x0 <= p[0] && p[0] <= x0 + dx && y0 <= p[1] && p[1] <= y0 + dy))) count++;
    }
  }
  return Math.max(1, count);
}
