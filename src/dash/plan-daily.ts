// 入力の部品「撮像計画ファイル出力」が Web ツール「日次の計算」で計算するとき（MIKAGE の設定ファイルの dailyService が use: server。
// 2026-12-20 tsudo「ブラウザとMIKAGEから呼べるのが大事で、必要なデータはそこから送り込むのが安全」）: このページが台帳・出力履歴などを
// 読んで材料にし（src/daily/material.ts）、ツールに上げて計算させる。手の変更のたびに、同じ材料とそれまでの手の変更を全部送る。
// 書き出しはしない（MIKAGE の入力の窓口に、手の変更と見ていた計画の印を添えて頼む。PlanFiles.tsx）。DOM なし。
import { makeMaterial, materialText, packMaterial, stampOf } from "../daily/material";
import { operate } from "../core/web-log";
import { type DailyResult, DailyTool, ToolStopped, ToolUnavailable } from "../daily/service";

/** 手の変更（/plan_files/change の本体から session を除いたもの）。 */
export type PlanChange = Record<string, unknown>;

/** 1 つのパネルの、Web ツールで計算した計画（材料のアップロード・手の変更）。 */
export class DailyPanel {
  private item = "";
  private stamp = "";
  /** 計算した日・保存先・システム（材料の target）。 */
  day = "";
  store = "";
  target = "";
  /** それまでの手の変更（この順に当てる）。 */
  changes: PlanChange[] = [];
  result: DailyResult | null = null;

  constructor(readonly tool: DailyTool) {}

  /** 計算させる（監査ログに残す）。結果がこの材料のものでなければ使わない。 */
  private async run(changes: PlanChange[], cancelled: () => boolean): Promise<DailyResult> {
    return operate("web-daily", this.tool.svc.task, async () => {
      const r = await this.tool.run(this.item, changes, cancelled);
      if (r.material && r.material !== this.stamp) throw new ToolUnavailable("Web ツールの応答が別の材料のもの");
      return r;
    }, (e) => e instanceof ToolStopped);
  }

  /**
   * 「計算」: 材料を読んで上げ、手の変更なしで計算させる。step は今していること（画面の言葉）。前の材料のアップロードは消す。
   */
  async start(o: { day: string; store: string; system: string; cancelled: () => boolean; step: (text: string) => void }): Promise<DailyResult> {
    o.step("台帳・出力履歴などを読み込み中");
    const material = await makeMaterial({
      day: o.day, store: o.store || null, target: o.system || null, cancelled: o.cancelled,
      progress: (n) => o.step(`台帳・出力履歴などを読み込み中（ArcGIS に ${n} 回）`),
    });
    const stamp = await stampOf(materialText(material));
    o.step("Web ツールに材料を送信中");
    const item = await this.tool.upload(await packMaterial(material));
    const old = this.item;
    this.item = item;
    this.stamp = stamp;
    if (old) void this.tool.remove(old);
    this.changes = [];
    this.result = null;
    this.day = o.day;
    this.store = material.store;
    this.target = o.system;
    o.step("Web ツールで計算中");
    this.result = await this.run([], o.cancelled);
    return this.result;
  }

  /** 手の変更を足して計算し直させる（断られたら足さない）。 */
  async change(body: PlanChange, cancelled: () => boolean): Promise<DailyResult> {
    if (!this.item) throw new ToolUnavailable("材料なし（「計算」を実行）");
    const changes = [...this.changes, body];
    const r = await this.run(changes, cancelled);
    this.changes = changes;
    this.result = r;
    return r;
  }

  /** 上げた材料を消す（パネルを閉じた・MIKAGE の計算に移った）。 */
  forget(): void {
    const item = this.item;
    this.item = "";
    this.stamp = "";
    this.changes = [];
    this.result = null;
    if (item) void this.tool.remove(item);
  }
}
