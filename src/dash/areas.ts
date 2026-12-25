// 地域の形（TBL_NAMED_AREA。地図の画面と同じもの: ui/map/state.ts）を、ダッシュボードの表示の上限（core/limit.ts）の中で。
import { computed } from "@preact/signals-react";
import { limit, nameOver, overText } from "../core/limit";
import * as ms from "../ui/map/state";

const over = computed(() => (limit.value && nameOver(limit.value, "TBL_NAMED_AREA") ? limit.value : null));
export const areaShapes = computed(() => (over.value ? null : ms.areaShapes.value));
export const areaProblem = computed(() => (over.value ? `地域の表は${overText(over.value)}` : ms.areaProblem.value));
export const loadAreas = (): Promise<void> => (over.peek() ? Promise.resolve() : ms.loadAreas());
