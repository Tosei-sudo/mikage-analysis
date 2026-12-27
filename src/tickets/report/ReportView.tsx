// 画面「レポート」。project: 選んだプロジェクトの ID（"" はすべて）。
import { Soon } from "../Soon";

export function ReportView(_: { project: string }) {
  return <Soon what="レポート" />;
}
