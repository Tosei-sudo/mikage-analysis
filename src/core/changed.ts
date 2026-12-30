// ほかの画面が読んだものが古くなった合図（その画面が見て、自分で読み直す）。
import { signal } from "@preact/signals-react";

/** 分類体系が変わった回数（「データ管理」で統合した・元に戻した）。 */
export const classesChanged = signal(0);
