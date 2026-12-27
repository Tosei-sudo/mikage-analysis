// プロジェクトの設定のタブの続き（目標の時間・進める順番・項目・承認・自動化・テンプレート・繰り返し）。保存は各タブの中で。
import type { ComponentType } from "react";
import type { Project } from "../api";
import { ApprovalTab } from "./ApprovalTab";
import { FieldsTab } from "./FieldsTab";
import { FlowTab } from "./FlowTab";
import { RulesTab } from "./RulesTab";
import { SlaTab } from "./SlaTab";
import { RepeatsTab, TemplatesTab } from "./TemplatesTab";

export const SETTING_TABS: { id: string; label: string; Body: ComponentType<{ project: Project }> }[] = [
  { id: "fields", label: "項目", Body: FieldsTab },
  { id: "sla", label: "目標の時間", Body: SlaTab },
  { id: "flow", label: "進める順番", Body: FlowTab },
  { id: "approval", label: "承認", Body: ApprovalTab },
  { id: "rules", label: "自動化", Body: RulesTab },
  { id: "templates", label: "テンプレート", Body: TemplatesTab },
  { id: "repeats", label: "繰り返し", Body: RepeatsTab },
];
