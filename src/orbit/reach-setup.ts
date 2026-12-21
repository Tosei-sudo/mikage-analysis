// SQL の関数 SAT_REACH が引く衛星カタログを、撮像計画の部品と同じ読み方（loadSatellites）で読むようにする（main.ts が 1 度読む）。
// 設定ファイルを開き直したら読み直す。読めたら、読む前に問うたダッシュボードのパネルを出し直す。
import { reachLoaded } from "../dash/state";
import { loadSatellites } from "./load";
import { onReachLoaded, setReachLoader, setReachSatellites } from "./reach";

setReachLoader(async () => (await loadSatellites()).sats);
window.addEventListener("mikage:config", () => setReachSatellites([], 0));
onReachLoaded(reachLoaded);
