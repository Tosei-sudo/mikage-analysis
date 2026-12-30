// ナレッジの画面に出ている記事の機密区分（画面のいちばん上の帯が読む）。画面を開くまで記事を読まないよう、値だけをここに置く。
import { signal } from "@preact/signals-react";
import type { Marking } from "../core/classification";

export const knowledgeLevel = signal<Marking | null>(null);
