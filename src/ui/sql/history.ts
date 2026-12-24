import { signal } from "@preact/signals-react";
import type { HistoryItem } from "../../history/model";
export const items = signal<HistoryItem[]>([]);
