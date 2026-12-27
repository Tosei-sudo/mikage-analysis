// チケットの画面に出ているものの機密区分（画面のいちばん上の帯が読む）。画面を開くまでチケットの中身を読まないよう、値だけをここに置く。
import { signal } from "@preact/signals-react";
import type { Marking } from "../core/classification";

export const ticketLevel = signal<Marking | null>(null);
