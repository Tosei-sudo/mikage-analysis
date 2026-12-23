// 空間 ETL のタブの状態（組み立て・選んだ部品・MIKAGE の接続とフォルダ・最後の試し実行・問題）。
// 組み立ては業務データではないが、ブラウザには残さない（保存は JSON のファイル）。
import { computed, signal } from "@preact/signals-react";
import * as api from "./api";
import {
  addNode, checkLocal, connect as connectNodes, disconnect as disconnectNodes, emptyPipeline, parsePipeline, patchNode, pipelineKey,
  pipelineText, removeNodes, type EtlNode, type Pipeline, type Pos, type Problem, type Shelf, type TryAnswer,
} from "./model";
import { fileStamp, safeName, saveText } from "../export/save";

export const pipeline = signal<Pipeline>(emptyPipeline());
/** 選んだ部品（右の欄と下の表が見るもの）。 */
export const selected = signal<string | null>(null);
/** 保存したときの組み立て（目印）と時刻。 */
export const savedKey = signal(pipelineKey(pipeline.peek()));
export const savedAt = signal<Date | null>(null);
export const dirty = computed(() => pipelineKey(pipeline.value) !== savedKey.value);

/** MIKAGE の接続・フォルダ（開いたときに 1 回）。 */
export const places = signal<api.Places | null>(null);
export const placesError = signal("");

/** 組み立ての問題（MIKAGE の check。聞けないときは線のつながりだけの目安）。 */
export const problems = signal<Problem[]>([]);

/** 試し実行の値（実行時の値の名前 → 値。空は既定）。 */
export const tryValues = signal<Record<string, string>>({});

export interface TryRun {
  key: string;
  at: Date;
  answer: TryAnswer;
}
/** 最後の試し実行（どの組み立てのものか: key）。 */
export const lastTry = signal<TryRun | null>(null);
/** 今の組み立ての試し実行が通っているか（公開のボタン）。 */
export const tryPassed = computed(() => {
  const t = lastTry.value;
  return Boolean(t && t.answer.ok && t.key === pipelineKey(pipeline.value));
});

/** 動いている仕事（試し実行・一覧）。 */
export const running = signal<{ id: string; what: string; progress: api.Progress[]; seconds: number } | null>(null);
let stopWanted = false;

export const SDE_FIRST = () => places.peek()?.places.find((p) => p.kind === "sde")?.name ?? "";
export const FOLDER_FIRST = () => places.peek()?.places.find((p) => p.kind === "folder")?.name ?? "";

// ---- 組み立ての変更 ---------------------------------------------------------------------------------------

export function set(p: Pipeline): void {
  pipeline.value = p;
  scheduleCheck();
}

export function add(shelf: Shelf, pos: Pos): string {
  const { pipeline: p, id } = addNode(pipeline.peek(), shelf, pos, { sde: SDE_FIRST(), folder: FOLDER_FIRST() });
  set(p);
  selected.value = id;
  return id;
}

export function patch(id: string, change: Partial<EtlNode>): void {
  set(patchNode(pipeline.peek(), id, change));
}

export function move(id: string, pos: Pos): void {
  // 位置だけ: 問題は変わらない（check は呼ばない）
  pipeline.value = patchNode(pipeline.peek(), id, { pos: { x: Math.round(pos.x), y: Math.round(pos.y) } });
}

export function remove(ids: string[]): void {
  if (!ids.length) return;
  set(removeNodes(pipeline.peek(), new Set(ids)));
  if (selected.peek() && ids.includes(selected.peek()!)) selected.value = null;
}

export function link(source: string, target: string, port: string): void {
  set(connectNodes(pipeline.peek(), source, target, port));
}

export function unlink(source: string, target: string, port: string): void {
  set(disconnectNodes(pipeline.peek(), source, target, port));
}

export function rename(name: string): void {
  set({ ...pipeline.peek(), name });
}

// ---- 問題 ---------------------------------------------------------------------------------------------

let timer: ReturnType<typeof setTimeout> | null = null;
let asked = 0;
/** 少し待ってから MIKAGE に問題を聞く（打っているあいだは聞かない）。 */
export function scheduleCheck(ms = 350): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void checkNow(), ms);
}

export async function checkNow(): Promise<void> {
  const p = pipeline.peek();
  const n = ++asked;
  let found: Problem[];
  try {
    found = places.peek() ? await api.check(p) : checkLocal(p);
  } catch {
    found = checkLocal(p);
  }
  if (n === asked) problems.value = found;
}

export const errors = computed(() => problems.value.filter((x) => (x.level ?? "error") === "error"));
export const warnings = computed(() => problems.value.filter((x) => x.level === "warn"));
/** 部品ごとの問題。 */
export const problemsOf = (id: string) => problems.value.filter((x) => x.node === id);

// ---- MIKAGE ---------------------------------------------------------------------------------------------

export async function loadPlaces(): Promise<void> {
  try {
    places.value = await api.places();
    placesError.value = "";
  } catch (e) {
    placesError.value = (e as Error).message;
  }
  scheduleCheck(0);
}

/** 試し実行（今の組み立てと値）。終われば lastTry。 */
export async function runTry(): Promise<TryRun> {
  const p = pipeline.peek();
  const key = pipelineKey(p);
  const values = Object.fromEntries(Object.entries(tryValues.peek()).filter(([, v]) => v !== ""));
  stopWanted = false;
  const id = await api.startTry(p, values);
  running.value = { id, what: "try", progress: [], seconds: 0 };
  try {
    const answer = await api.follow<TryAnswer>(id, (j) => {
      running.value = { id, what: "try", progress: j.progress ?? [], seconds: j.seconds ?? 0 };
    }, () => stopWanted);
    const run = { key, at: new Date(), answer: answer ?? { ok: false, messages: ["MIKAGE の答えが空"] } };
    lastTry.value = run;
    // 失敗した部品があれば選ぶ（下の表に理由）
    if (run.answer.failed) selected.value = run.answer.failed;
    if (run.answer.problems?.length) problems.value = run.answer.problems;
    return run;
  } finally {
    running.value = null;
  }
}

export function stopRunning(): void {
  stopWanted = true;
}

// ---- ファイル -------------------------------------------------------------------------------------------

/** JSON のファイルに保存（名前は組み立ての名前）。 */
export function save(): void {
  const p = pipeline.peek();
  saveText(`${safeName(p.name)}.etl.json`, pipelineText(p), "application/json", { what: "web-etl", used: null });
  savedKey.value = pipelineKey(p);
  savedAt.value = new Date();
}

/** 開いたファイルの組み立て（形が違えば投げる）。 */
export function open(text: string): void {
  const p = parsePipeline(text);
  pipeline.value = p;
  savedKey.value = pipelineKey(p);
  savedAt.value = null;
  selected.value = null;
  lastTry.value = null;
  tryValues.value = {};
  scheduleCheck(0);
}

/** 新しい組み立て。 */
export function reset(): void {
  open(JSON.stringify(emptyPipeline(`組み立て_${fileStamp()}`)));
}
