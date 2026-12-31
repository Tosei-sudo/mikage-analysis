// パネル 1 つの描画の誤りを、そのパネルの中だけにとどめる（包まないと、どれか 1 つの誤りでページ全体が白くなる）。
// パネルの設定か読んだ答えが変わったら、もう一度描く。
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Notice } from "@/components/app";
import { broke } from "../core/web-log";
import { KIND_LABEL, type Panel } from "./model";
import type { PanelResult } from "./state";

interface Props { p: Panel; r?: PanelResult; children: ReactNode }

export class PanelGuard extends Component<Props, { error: string }> {
  state = { error: "" };

  static getDerivedStateFromError(e: unknown) {
    return { error: (e instanceof Error ? e.message : String(e)) || "不明" };
  }

  componentDidCatch(e: unknown, info: ErrorInfo) {
    const { p } = this.props;
    broke(e, p.title || KIND_LABEL[p.kind], info.componentStack ?? "");
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && (prev.p !== this.props.p || prev.r !== this.props.r)) this.setState({ error: "" });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <Notice tone="bad" className="panelBroken m-1">このパネルの表示でエラー: {this.state.error}（「編集…」で設定を確認するか、「更新」で再読み込み）</Notice>;
  }
}
