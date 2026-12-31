// 入力のパネル: 部品の共通の作り（MIKAGE から開いたときだけ・大画面は表示だけ・部品が使えない理由・対象の選び方・書き込む人）と、
// 部品の本体の一覧（BODIES: 1 行 1 部品。本体は inputs/<名前>.tsx）。決まりは inputs.ts の頭に。
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { limit, sentCap } from "../core/limit";
import { mikage } from "../core/mikage";
import type { Panel } from "./model";
import * as st from "./state";
import { INPUT_PARTS, type InputPart, type InputTarget, type TargetRow, inputPart, targetColumn, targetRows, valueOf } from "./inputs";
import { type PartState, inputCall, inputState, inputStateError, keepInputState, loadInputState } from "./input-api";
import { type InputProps, DRAFT_NOTE, WALL_NOTE } from "./inputs/common";
import { cardColumns } from "./image-cards";
import { catalogOfData } from "./mikage-views";
import { panelOver } from "./used";
import { later } from "../ui/later";

/** 部品の本体（1 行 1 部品。はじめて出すときに読む）。 */
const BODIES: Record<string, ComponentType<InputProps>> = {
  // 段 1
  review: later(() => import("./inputs/Review").then((m) => m.ReviewInput)),
  work: later(() => import("./inputs/Work").then((m) => m.WorkInput)),
  check: later(() => import("./inputs/Check").then((m) => m.CheckInput)),
  handover: later(() => import("./inputs/Handover").then((m) => m.HandoverInput)),

  // 段 2
  reference: later(() => import("./inputs/Reference").then((m) => m.ReferenceInput)),
  events: later(() => import("./inputs/Events").then((m) => m.EventsInput)),
  approval: later(() => import("./inputs/Approval").then((m) => m.ApprovalInput)),
  interests: later(() => import("./inputs/Interests").then((m) => m.InterestsInput)),

  // 段 3
  obs_new: later(() => import("./inputs/ObsNew").then((m) => m.ObsNewInput)),
  obs_edit: later(() => import("./inputs/ObsEdit").then((m) => m.ObsEditInput)),
  alert: later(() => import("./inputs/Alert").then((m) => m.AlertInput)),
  request: later(() => import("./inputs/Request").then((m) => m.RequestInput)),
  outage: later(() => import("./inputs/Outage").then((m) => m.OutageInput)),

  // 追加の部品
  request_board: later(() => import("./inputs/RequestBoard").then((m) => m.RequestBoardInput)),
  request_detail: later(() => import("./inputs/RequestDetail").then((m) => m.RequestDetailInput)),
  org_areas: later(() => import("./inputs/OrgAreas").then((m) => m.OrgAreasInput)),
  plan_files: later(() => import("./inputs/PlanFiles").then((m) => m.PlanFilesInput)),
  quota: later(() => import("./inputs/Quota").then((m) => m.QuotaInput)),
};

function Center({ children }: { children: ReactNode }) {
  return <div className="m-auto max-w-md px-2 text-center">{children}</div>;
}

export function InputBody({ p, r }: { p: Panel; r?: st.PanelResult }) {
  const part = inputPart(p.input?.part);
  const on = mikage.on && mikage.inputs;
  const cap = sentCap(limit.value);
  useEffect(() => {
    if (!on) return;
    void loadInputState();
    const timer = setInterval(() => void keepInputState(), 60_000);
    return () => clearInterval(timer);
  }, [on, cap]);
  if (!part) return <Center><Note>入力の部品が不明（「{p.input?.part ?? ""}」。このツールの更新が必要）</Note></Center>;
  if (!on) {
    return (
      <Center>
        <Note>{part.label}: 入力は MIKAGE から開いた場合のみ可能（書き込みは MIKAGE が実行）。MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」から開く</Note>
      </Center>
    );
  }
  const all = inputState.value;
  if (!all) {
    const why = inputStateError.value;
    if (!why) return <Center><Spinner /></Center>;
    return (
      <Center>
        <Notice tone="bad">{why}</Notice>
        <Button size="sm" variant="outline" className="retryState mt-1.5" onClick={() => void loadInputState(true)}>最新を取得</Button>
      </Center>
    );
  }
  const s = all.parts[part.id];
  if (!s) return <Center><Note>この MIKAGE に「{part.label}」なし（MIKAGE の更新が必要）</Note></Center>;
  if (!s.ok) return <Center><Notice tone="warn">{part.label}: {s.why || all.problem}</Notice></Center>;
  const over = panelOver(p, r, s);
  if (over) return <Center><Note className="overLimit">{over}</Note></Center>;
  return <Ready key={cap} p={p} r={r} part={part} state={s} user={all.user} cap={s.capped ? cap : ""} />;
}

function Ready({ p, r, part, state, user, cap }: { p: Panel; r?: st.PanelResult; part: InputPart; state: PartState; user: string; cap: string }) {
  const wall = st.showOnly.value;
  const t = useTargets(p, r, part.target, p.input?.column ?? "");
  const Body = BODIES[part.id];
  // 部品への頼みの答えを待つ間（ボタンは部品が押せなくする。useAct の busy）: 下の行に出す
  const [asking, setAsking] = useState(0);
  const call = async <T,>(path: string, body?: unknown): Promise<T> => {
    setAsking((n) => n + 1);
    try {
      return await inputCall<T>(part.id, path, body, cap);
    } finally {
      setAsking((n) => n - 1);
    }
  };
  return (
    <div className="inputPart flex h-full min-h-0 flex-col gap-1.5" data-part={part.id}>
      {t.bar}
      <div className="min-h-0 flex-1 overflow-auto">
        {t.wait ? <div className="flex h-full"><Center>{t.wait}</Center></div> : <Body p={p} part={part} state={state} user={user} wall={wall} targets={t.rows} scope={t.scope} column={t.column ?? ""} call={call} />}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Note className="inputWho text-[11px]">{wall ? (st.item.value?.draftOf ? DRAFT_NOTE : WALL_NOTE) : `書き込み: MIKAGE${user ? `（${user}）` : ""}`}</Note>
        {asking ? <span role="status" className="inputWait ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground animate-in fade-in delay-500 fill-mode-backwards"><Spinner className="size-3" />MIKAGE の応答待ち…</span> : null}
      </div>
    </div>
  );
}

/**
 * 対象: ほかのパネルで選んだ行（このパネルのデータを、つなぐ列で絞り込んだもの）。何も選んでいなければ、ここで選ぶ（新しい順）。
 * 1 つずつの部品は、いくつも選んだらその中から選ぶ。
 * 一覧を自分で出す部品（target.scope）: 対象は選ばず、選択で絞った行の ID（scope。選んでいなければ null）を渡す。
 * 入力の部品と表示の部品で共通（`given`: パネルで決めた ID の列）。
 */
export function useTargets(p: Panel, r: st.PanelResult | undefined, tg: InputTarget | null, given: string): { rows: TargetRow[]; bar: ReactNode; wait: ReactNode; scope: Set<string> | null; column?: string } {
  const [picked, setPicked] = useState("");
  const d = st.layout.value.data.find((x) => x.name === p.data);
  const a = r?.answer;
  const selected = Boolean(r?.base);
  const roleColumn = useMemo(() => {
    const cat = tg?.kind === "TBL_IMAGE_CATALOG" ? catalogOfData(p.data) : null;
    return cat ? cardColumns(cat.table).id : "";
  }, [tg, p.data]);
  const column = a && tg ? targetColumn(a.columns, given, d?.key ?? "", roleColumn, tg.guesses) : "";
  const found = useMemo(() => (a && column && !tg?.scope ? targetRows(a.columns, a.rows, column, selected && tg && tg.most > 1 ? tg.most : 300) : { list: [], more: false }), [a, column, selected, tg]);
  const scope = useMemo(() => (a && column && tg?.scope && selected ? new Set(targetRows(a.columns, a.rows, column, Number.MAX_SAFE_INTEGER).list.map((x) => x.id)) : null), [a, column, selected, tg]);
  if (!tg) return { rows: [], bar: null, wait: null, scope: null };
  // 一覧を自分で出す部品は、データ・ID の列がなくても出す（絞らないだけ）
  if (tg.scope) return { rows: [], bar: null, wait: null, scope, column };
  if (!p.data) return { rows: [], bar: null, wait: <Note>対象のデータなし（「編集…」で元のデータを選択）</Note>, scope: null };
  if (r?.state === "error") return { rows: [], bar: null, wait: <Notice tone="bad">{r.error}</Notice>, scope: null };
  if (!a) return { rows: [], bar: null, wait: <Spinner />, scope: null };
  if (!column) return { rows: [], bar: null, wait: <Note>{tg.word} ID の列なし（「編集…」で対象の列を選択）</Note>, scope: null };
  const time = st.timeColumnOf(p.data);
  const label = (x: TargetRow) => {
    const v = valueOf(x.row, time);
    const name = tg.names?.map((c) => valueOf(x.row, c)).find((n) => n !== null && n !== undefined && n !== "");
    const head = name === undefined ? x.id : String(name);
    return v === null || v === undefined || v === "" ? head : `${head}（${String(v).slice(0, 16)}）`;
  };
  const list = found.list;
  const one = tg.most === 1;
  const choose = (options: TargetRow[], placeholder: string) => {
    const now = options.find((x) => x.id === picked) ?? (placeholder ? null : options[0]);
    return {
      now,
      el: (
        <NativeSelect size="sm" className="min-w-0 flex-1" value={now?.id ?? ""} aria-label={`対象の${tg.word}`} onChange={(e) => setPicked(e.target.value)}>
          {placeholder ? <NativeSelectOption value="">{placeholder}</NativeSelectOption> : null}
          {options.map((x) => <NativeSelectOption key={x.id} value={x.id}>{label(x)}</NativeSelectOption>)}
        </NativeSelect>
      ),
    };
  };
  let rows: TargetRow[];
  let bar: ReactNode;
  if (selected) {
    if (!list.length) return { rows: [], bar: null, wait: <Note>選択した行に{tg.word}なし（{column} が空）</Note>, scope: null };
    if (one && list.length > 1) {
      const c = choose(list, "");
      rows = c.now ? [c.now] : [];
      bar = <TargetLine word={tg.word}>{c.el}<Note className="shrink-0">選択 {list.length}{found.more ? " 以上" : ""} 件から</Note></TargetLine>;
    } else {
      rows = list;
      bar = <TargetLine word={tg.word}><span className="targetText min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium">{list.length === 1 ? label(list[0]) : `選択中 ${list.length}${found.more ? "（上限）" : ""} 件`}</span></TargetLine>;
    }
  } else {
    if (!list.length) return { rows: [], bar: null, wait: tg.optional ? null : <Note>{tg.word}なし</Note>, scope: null };
    const c = choose(list, `（他のパネルか、ここで${tg.word}を選択）`);
    rows = c.now ? [c.now] : [];
    bar = <TargetLine word={tg.word}>{c.el}</TargetLine>;
  }
  return { rows, bar, wait: rows.length || tg.optional ? null : <Note>他のパネル（表・画像のカード・地図など）か上の欄で{tg.word}を選択</Note>, scope: null };
}

function TargetLine({ word, children }: { word: string; children: ReactNode }) {
  return (
    <div className="inputTarget flex shrink-0 items-center gap-2 text-sm">
      <span className="shrink-0 text-xs text-muted-foreground">対象の{word}</span>
      {children}
    </div>
  );
}

/** パネルの編集: 部品と対象の列。 */
export function InputFields({ p, set, columns }: { p: Panel; set: (patch: Partial<Panel>) => void; columns: string[] }) {
  const part = inputPart(p.input?.part);
  // 部品を変えたら、前の部品の題名・説明のままなら新しい部品のものに。対象の表が違えば、決めた列も外す
  const change = (id: string) => {
    const next = inputPart(id);
    const column = p.input?.column && part?.target && next?.target?.kind === part.target.kind ? p.input.column : "";
    set({
      input: { part: id, ...(column ? { column } : {}) },
      ...(part && next && p.title === part.label ? { title: next.label } : {}),
      ...(part && next && p.note === part.hint ? { note: next.hint } : {}),
    });
  };
  return (
    <>
      <div className="flex items-center gap-2 py-1 text-sm">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">部品</span>
        <NativeSelect size="sm" value={p.input?.part ?? ""} aria-label="入力の部品" onChange={(e) => change(e.target.value)}>
          {INPUT_OPTIONS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      {part?.target ? (
        <div className="flex items-center gap-2 py-1 text-sm">
          <span className="w-[5.5rem] shrink-0 text-muted-foreground">{part.target.word} ID の列</span>
          <NativeSelect size="sm" value={p.input?.column ?? ""} aria-label="対象の列" onChange={(e) => set({ input: { part: p.input?.part ?? "", ...(e.target.value ? { column: e.target.value } : {}) } })}>
            <NativeSelectOption value="">自動（データの ID の列・{part.target.guesses.join("・")}）</NativeSelectOption>
            {columns.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
          </NativeSelect>
        </div>
      ) : null}
    </>
  );
}

const INPUT_OPTIONS: [string, string][] = INPUT_PARTS.map((x) => [x.id, x.label]);
