// プロジェクトの設定のタブの続き（目標の時間・進める順番・項目・承認・自動化・テンプレート・繰り返し）。保存は各タブの中で。
import type { ComponentType } from "react";
import type { Project } from "../api";

export const SETTING_TABS: { id: string; label: string; Body: ComponentType<{ project: Project }> }[] = [];
