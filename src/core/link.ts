// MIKAGE とのつながりを見る（2026-12-23、tsudo「QGIS立ち上げ直したときとかめんどくさい」→ 合言葉をやめて固定アドレスに）:
// QGIS を閉じるとページの頭に「MIKAGE の起動待ち」を出し、起動し直したら自動でつなぎ直す。開いたままのダッシュボードの編集は残る。
//
// - MIKAGE に mikage/alive を聞く（MIKAGE の起動の印とページの版だけの軽い答え）。見えているタブだけ（隠れている間は聞かず、
//   前に出たときにすぐ聞く。いくつもタブを開いていても、起動し直した MIKAGE とサーバーに一度に問い合わせない）。
// - 起動の印が変わっていたら、つなぎ直す（やり方は ui/reconnect.ts）。QGIS を閉じた時を見ていなくても（隠れていたタブ・
//   MIKAGE の再読み込み）つなぎ直す。
// - 答えが遅い（QGIS が忙しい）・ほかのプログラムの答えのときは、何も決めない。
import { signal } from "@preact/signals-react";
import { mikage } from "./mikage";

/** MIKAGE の起動待ち（QGIS を閉じた）。 */
export const away = signal(false);
/** MIKAGE に、このページより新しい（別の）版のページがある（MIKAGE の更新）。 */
export const newer = signal(false);
/** つなぎ直した回数（MIKAGE に聞く部品が、届かなかった問いを聞き直す）。 */
export const returned = signal(0);

export const CALM_MS = 10_000;
export const WAIT_MS = 3_000;
/** 1 度届かなかったとき、もう 1 度確かめるまで（MIKAGE の再読み込みの一瞬では知らせない）。 */
export const DOUBT_MS = 1_000;
const PATIENCE_MS = 8_000;

interface Alive { server: string; page: string }

/** MIKAGE の様子: 届かない（gone）・分からない（null）。 */
async function ask(): Promise<Alive | "gone" | null> {
  let res: Response;
  try {
    res = await fetch("mikage/alive", { cache: "no-store", signal: AbortSignal.timeout(PATIENCE_MS) });
  } catch (e) {
    return (e as Error).name === "TimeoutError" ? null : "gone";
  }
  try {
    const v = res.ok ? await res.json() as Partial<Alive> | null : null;
    return v && typeof v.server === "string" && v.server ? { server: v.server, page: typeof v.page === "string" ? v.page : "" } : null;
  } catch {
    return null;
  }
}

export interface LinkUse {
  /** 設定ファイルを開いているか（まだなら、起動の印が同じでもつなぎ直しを頼む）。 */
  settled: () => boolean;
  /** つなぎ直す（mikage.server を新しくする）。まだつなげなければ false（少しして、もう一度頼む）。 */
  back: () => Promise<boolean>;
  /** このページの版。 */
  version: string;
}

/** 見始める。答えは、見るのをやめる関数と、すぐ見る関数。 */
export function watchLink(use: LinkUse): { stop: () => void; look: () => Promise<void> } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let missed = 0;
  let looking: Promise<void> | null = null;
  let stopped = false;

  const once = async (): Promise<void> => {
    const a = await ask();
    if (a === "gone") {
      missed++;
      if (missed > 1) away.value = true;
      return;
    }
    if (!a) return;
    missed = 0;
    if (a.server !== mikage.server || !use.settled()) {
      const again = a.server !== mikage.server && Boolean(mikage.server);
      if (!(await use.back())) {
        away.value = true;
        return;
      }
      if (again) returned.value++;
    }
    newer.value = Boolean(a.page) && a.page !== use.version;
    away.value = false;
  };
  const next = () => (missed === 1 ? DOUBT_MS : away.peek() || !use.settled() ? WAIT_MS : CALM_MS);
  const look = (): Promise<void> => {
    clearTimeout(timer);
    looking ??= once().catch(() => { /* 次に見直す */ }).finally(() => {
      looking = null;
      if (!stopped && !document.hidden) timer = setTimeout(() => void look(), next());
    });
    return looking;
  };
  const seen = () => {
    if (document.hidden) clearTimeout(timer);
    else void look();
  };
  document.addEventListener("visibilitychange", seen);
  timer = setTimeout(() => void look(), next());
  return {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    },
    look,
  };
}
