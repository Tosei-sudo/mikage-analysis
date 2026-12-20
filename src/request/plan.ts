// 日次の計算が使う撮像計画（MIKAGE の mikage/core/plan）の名前の受け口: 撮像計画の移し（src/orbit/）から渡す。
// 衛星（モードごと）・種別（satelliteKinds）・衛星の障害情報（onDay・stopped・warningOf・systemLimits・outageReason）。DOM なし。
export { ANY_KIND, BUILT_IN, SatelliteKind, SatelliteKinds, kinds, setKinds } from "../orbit/kinds";
export { plain } from "../orbit/names";
export {
  OUTAGE, OUTAGE_REASONS, OUTAGE_WARNING, SYSTEM_WARNING, type Outage, blocking, onDay, outageReason, stopped, systemLimits, warningOf,
} from "../orbit/outages";
export { type SatelliteSpec, platformKey, satelliteLabel } from "../orbit/satellites";
