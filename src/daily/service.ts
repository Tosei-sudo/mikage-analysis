// Web ツール「日次の計算」（ArcGIS Enterprise の GP サービス。タスク DailyPlan。QGIS_SKYWATCH の docs/daily-webtool.md）を
// このページから呼ぶ。読むだけの例外（README・CLAUDE.md・tests/unit/readonly.test.ts）: このツールへの材料のアップロード
// （uploads/upload）・計算（submitJob・jobs/…）・結果・アップロードの削除（uploads/{itemID}/delete）だけ。ArcGIS の表には書かない。
// どこに・いつ使うかは MIKAGE が決める（部品の state の daily。MIKAGE の設定ファイル dailyService）。トークンは MIKAGE に聞く
// （mikage/token。サーバーへ直接送れないときは MIKAGE に計算を頼む）。ツールは前の呼び出しを覚えないので、同じ材料（itemID）と
// それまでの手の変更を毎回送る。
import { CANNOT_REACH, type Route, routeFor } from "../core/direct";
import { MIKAGE_GONE } from "../core/mikage";
import type { PlanView } from "../dash/plan-files";

/** Web ツールの場所（MIKAGE の state の daily）。 */
export interface DailyService {
  /** …/GPServer。 */
  service: string;
  /** …/GPServer/DailyPlan。 */
  task: string;
  /** server: Web ツールで計算する。local: MIKAGE が計算する。 */
  use: "server" | "local";
  timeoutSeconds: number;
  /** MIKAGE の版（ツールの結果の mikage と違えば使わない。古い MIKAGE にはない）。 */
  mikage: string;
}

/** 部品の state の daily → Web ツール（なければ・形が違えば null）。 */
export function dailyServiceOf(value: unknown): DailyService | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const service = typeof v.service === "string" ? v.service.replace(/\/+$/, "") : "";
  const task = typeof v.task === "string" ? v.task.replace(/\/+$/, "") : service ? `${service}/DailyPlan` : "";
  if (!/^https?:\/\//i.test(service) || !/^https?:\/\//i.test(task)) return null;
  const seconds = typeof v.timeoutSeconds === "number" && Number.isFinite(v.timeoutSeconds) && v.timeoutSeconds > 0 ? v.timeoutSeconds : 180;
  return { service, task, use: v.use === "local" ? "local" : "server", timeoutSeconds: seconds, mikage: typeof v.mikage === "string" ? v.mikage : "" };
}

/** Web ツールに届かない（MIKAGE に計算を頼む）。 */
export class ToolUnavailable extends Error {}
/** Web ツールが断った・計算に失敗した。 */
export class ToolFailed extends Error {}
/** 取消。 */
export class ToolStopped extends Error {}

/** 結果（版 2: 最適化）。 */
export interface DailyResult {
  kind: string;
  version: number;
  mikage: string;
  material: string;
  view: PlanView & { stamp: string };
  misses: string[];
}

export const RESULT_KIND = "mikage-daily-result";
export const RESULT_VERSION = 2;

const DONE = "esriJobSucceeded";
const FAILED = new Set(["esriJobFailed", "esriJobCancelled", "esriJobTimedOut", "esriJobDeleted"]);

type Json = Record<string, unknown>;

/** まわり（テストで差し替える）。 */
export interface Env {
  route: (url: string, renew: boolean) => Promise<Route | null>;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const defaultEnv: Env = {
  route: (url, renew) => routeFor(url, renew),
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)),
};

/** ジョブの失敗の言葉（ツールのエラーのメッセージ。なければ状態）。 */
function jobWhy(a: Json): string {
  const messages = Array.isArray(a.messages) ? (a.messages as Json[]) : [];
  const errors = messages.filter((m) => m && m.type === "esriJobMessageTypeError").map((m) => String(m.description ?? "")).filter(Boolean);
  const state = String(a.jobStatus ?? "");
  const word = state === "esriJobTimedOut" ? "時間切れ" : state === "esriJobCancelled" ? "取消" : "失敗";
  return errors.length ? errors.join(" / ") : `計算が${word}（${state}）`;
}

/** 呼ぶ人（1 つの部品のパネルに 1 つ）。 */
export class DailyTool {
  constructor(readonly svc: DailyService, private readonly env: Env = defaultEnv) {}

  /** トークン（サービスの URL で MIKAGE に聞く）。直接送れなければ ToolUnavailable。 */
  private async route(renew = false): Promise<Route> {
    const r = await this.env.route(this.svc.service, renew);
    if (!r) throw new ToolUnavailable(MIKAGE_GONE);
    if (!r.direct) throw new ToolUnavailable(r.why || "MIKAGE が担当");
    return r;
  }

  /** 1 回の要求（form は token・f を除いたもの）。498・499 は 1 度だけトークンを聞き直す。 */
  private async send(url: string, form: () => FormData | URLSearchParams): Promise<Json> {
    let route = await this.route();
    for (let tried = 0; ; tried++) {
      const body = form();
      body.set("f", "json");
      if (route.token) body.set("token", route.token);
      let text: string;
      let status: number;
      try {
        const res = await this.env.fetch(url, {
          method: "POST", body, mode: "cors", credentials: "omit", cache: "no-store",
          referrerPolicy: route.token ? "origin" : "no-referrer",
        });
        status = res.status;
        text = await res.text();
      } catch {
        throw new ToolUnavailable(CANNOT_REACH);
      }
      let a: Json;
      try {
        a = JSON.parse(text) as Json;
      } catch {
        throw new ToolUnavailable(`Web ツールの応答が JSON 以外（HTTP ${status}${status === 401 || status === 403 ? "。サインインが必要な可能性" : ""}）`);
      }
      const error = a && typeof a.error === "object" && a.error ? (a.error as Json) : null;
      if (!error) return a;
      const code = Number(error.code) || status;
      if ((code === 498 || code === 499) && tried === 0) {
        route = await this.route(true);
        continue;
      }
      const details = Array.isArray(error.details) ? error.details.filter(Boolean).join(" / ") : "";
      const message = `${String(error.message || "エラー")}${details ? `（${details}）` : ""}`;
      // サービスがない・入れない: MIKAGE に頼む。それ以外はツールの答え
      if (code === 404 || code === 403 || code === 401 || code === 498 || code === 499) throw new ToolUnavailable(`Web ツールは利用不可: ${message}`);
      throw new ToolFailed(`Web ツール: ${message}`);
    }
  }

  /** 材料の .zip を上げる → itemID。 */
  async upload(zip: Blob): Promise<string> {
    const a = await this.send(`${this.svc.service}/uploads/upload`, () => {
      const f = new FormData();
      f.set("file", zip, "material.zip");
      f.set("description", "日次の計算の材料");
      return f;
    });
    const item = a.item && typeof a.item === "object" ? (a.item as Json) : null;
    const id = item ? String(item.itemID ?? "") : "";
    if (!id) throw new ToolFailed("Web ツール: 材料のアップロードの応答に itemID なし");
    return id;
  }

  /**
   * 計算（材料と、それまでの手の変更をこの順に。write は書き出しのとき）→ 結果。timeoutSeconds を過ぎたら・取消で止める
   * （ジョブは取り消しを頼む）。
   */
  async run(itemID: string, changes: readonly unknown[], cancelled: () => boolean = () => false, write?: unknown): Promise<DailyResult> {
    const sub = await this.send(`${this.svc.task}/submitJob`, () => {
      const f = new URLSearchParams();
      f.set("material", JSON.stringify({ itemID }));
      f.set("changes", JSON.stringify(changes));
      if (write !== undefined) f.set("write", JSON.stringify(write));
      return f;
    });
    const job = String(sub.jobId ?? "");
    if (!job) throw new ToolFailed("Web ツール: 計算の受付の応答に jobId なし");
    const until = this.env.now() + this.svc.timeoutSeconds * 1000;
    let a: Json = sub;
    for (let wait = 300; String(a.jobStatus ?? "") !== DONE; wait = Math.min(2000, wait * 1.5)) {
      if (FAILED.has(String(a.jobStatus ?? ""))) throw new ToolFailed(`Web ツール: ${jobWhy(a)}`);
      if (cancelled()) {
        await this.cancel(job);
        throw new ToolStopped("取消");
      }
      if (this.env.now() > until) {
        await this.cancel(job);
        throw new ToolFailed(`Web ツール: 計算が ${this.svc.timeoutSeconds} 秒以内に未完了（MIKAGE の設定ファイル dailyService の timeoutSeconds）`);
      }
      await this.env.sleep(wait);
      a = await this.send(`${this.svc.task}/jobs/${encodeURIComponent(job)}`, () => new URLSearchParams());
    }
    const out = await this.send(`${this.svc.task}/jobs/${encodeURIComponent(job)}/results/result`, () => new URLSearchParams());
    let result: DailyResult;
    try {
      result = (typeof out.value === "string" ? JSON.parse(out.value) : out.value) as DailyResult;
    } catch {
      throw new ToolFailed("Web ツール: 結果が JSON 以外");
    }
    if (!result || result.kind !== RESULT_KIND) throw new ToolFailed("Web ツール: 結果の形式が不一致");
    if (result.version !== RESULT_VERSION) throw new ToolUnavailable(`Web ツールの結果の版（${result.version}）がこのページ（${RESULT_VERSION}）と不一致`);
    // MIKAGE は版の違うツールの答えを使わない（書き出しで計算し直すと違う計画になる）: このページも使わず MIKAGE に頼む
    if (this.svc.mikage && result.mikage !== this.svc.mikage) {
      throw new ToolUnavailable(`Web ツールの MIKAGE（${result.mikage}）がこの MIKAGE（${this.svc.mikage}）と不一致。Web ツールの再公開が必要`);
    }
    return result;
  }

  /** ジョブの取り消しを頼む（できなくてもよい）。 */
  private async cancel(job: string): Promise<void> {
    try {
      await this.send(`${this.svc.task}/jobs/${encodeURIComponent(job)}/cancel`, () => new URLSearchParams());
    } catch { /* 取り消せなくても、ツールはそのうち終わる */ }
  }

  /** 上げた材料を消す（できなくてもよい。サーバーも古いものは消す）。 */
  async remove(itemID: string): Promise<void> {
    try {
      await this.send(`${this.svc.service}/uploads/${encodeURIComponent(itemID)}/delete`, () => new URLSearchParams());
    } catch { /* 残ってもサーバーが消す */ }
  }
}
