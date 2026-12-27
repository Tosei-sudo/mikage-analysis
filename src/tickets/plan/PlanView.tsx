// 画面「計画」（スプリント・リリース・カレンダー）。project: 選んだプロジェクトの ID（"" はすべて）。
import { Soon } from "../Soon";

export function PlanView(_: { project: string }) {
  return <Soon what="計画" />;
}
