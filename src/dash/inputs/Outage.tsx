// 入力「衛星の障害情報」: 衛星・システムの障害の一覧（復旧していないもの。復旧済みも出せる）と、新規・編集・復旧・削除（MIKAGE の
// 「衛星・システムの障害情報…」と同じ。影響は選ぶ: 撮像停止・使用不可の方向・上限・夜間）。保存すると MIKAGE の撮像計画・撮像予定にすぐ効く。
// 一覧は撮像依頼か撮像計画の担当、登録・復旧・削除は撮像計画の担当。書くのは MIKAGE（mikage/input/outage/list・save・recover・delete）。
import { useEffect, useRef, useState } from "react";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri";
import { timeText } from "../../core/zone";
import * as masters from "../masters";
import { written } from "../input-api";
import { type InputProps, useAct, when } from "./common";
import { LIMITS, type OutageValue, blankOutage, changesOf, limitOf, timeOf } from "./forms";

interface Listed {
  outages: OutageValue[];
  count: number;
}

/** 状態の色（MIKAGE の一覧と同じ: 発生中・見込み超過は赤、予定は橙、復旧済みは灰）。 */
const STATUS_TONE: Record<string, string> = { 発生中: "#dc2626", 見込み超過: "#b91c1c", 予定: "#d97706", 復旧済み: "#71717a" };

function OutageForm({ value, state, onSave, onCancel, busy }: {
  value: OutageValue; state: InputProps["state"]; onSave: (v: OutageValue) => void; onCancel: () => void; busy: boolean;
}) {
  const sats = (state.satellites as Record<string, Record<string, string[]>> | undefined) ?? {};
  const systems = (state.systems as string[] | undefined) ?? [];
  const directions = (state.directions as [string, string][] | undefined) ?? [];
  const [v, setV] = useState(value);
  const [opened] = useState({ start: value.start ? timeText(value.start) : "", expected: value.expected ? timeText(value.expected) : "", recovered: value.recovered ? timeText(value.recovered) : "" });
  const [times, setTimes] = useState(opened);
  // 上限は打った文字のまま持ち、保存のときに読む（打つたびに数にすると「22.」の点が消える）
  const [limits, setLimits] = useState<Record<string, string>>(() => Object.fromEntries(LIMITS.map(([role]) => [role, value[role] == null ? "" : String(value[role])])));
  const set = (patch: Partial<OutageValue>) => setV({ ...v, ...patch });
  const sensors = Object.keys(sats[v.satellite] ?? {}).filter(Boolean);
  const modes = (sats[v.satellite] ?? {})[v.sensor] ?? [];
  // 欄は分まで。直していない日時は表の値のまま（秒を落とさない）
  const read = (k: "start" | "expected" | "recovered") => (times[k] === opened[k] ? value[k] : timeOf(times[k]));
  const parsed = { start: read("start"), expected: read("expected"), recovered: read("recovered") };
  const bad = parsed.start == null ? "発生日時を入力（YYYY-MM-DD HH:MM）" : parsed.expected === undefined || parsed.recovered === undefined ? "日時の形式が不正（YYYY-MM-DD HH:MM）"
    : !v.forSystem && !v.satellite ? "衛星を選択" : v.forSystem && !v.system ? "システムを選択" : "";
  const shown = LIMITS.filter(([, , , , sys]) => !sys || v.forSystem);
  const readLimits = shown.map(([role, label, , whole]) => ({ role, ...limitOf(limits[role] ?? "", label, whole) }));
  const wrong = bad || (readLimits.find((x) => x.bad)?.bad ?? "");
  const limit = (role: keyof OutageValue, label: string, unit: string, whole: boolean) => (
    <label key={role} className="inline-flex items-center gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <Input className="h-6 w-16 text-xs" inputMode={whole ? "numeric" : "decimal"} aria-label={label} aria-invalid={Boolean(readLimits.find((x) => x.role === role)?.bad)}
        value={limits[role] ?? ""} onChange={(e) => setLimits({ ...limits, [role]: e.target.value })} />
      <span className="text-muted-foreground">{unit}</span>
    </label>
  );
  return (
    <div className="outageForm flex flex-col gap-1 rounded border p-1.5">
      {systems.length ? (
        <FieldRow label="対象">
          <NativeSelect size="sm" value={v.forSystem ? "system" : "satellite"} aria-label="対象" onChange={(e) => set({ forSystem: e.target.value === "system" })}>
            <NativeSelectOption value="satellite">衛星の障害</NativeSelectOption>
            <NativeSelectOption value="system">システムの受付停止・臨時の上限</NativeSelectOption>
          </NativeSelect>
        </FieldRow>
      ) : null}
      {v.forSystem ? (
        <FieldRow label="システム">
          <NativeSelect size="sm" value={v.system} aria-label="システム" onChange={(e) => set({ system: e.target.value })}>
            <NativeSelectOption value="">（選択）</NativeSelectOption>
            {systems.map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : (
        <FieldRow label="衛星">
          <NativeSelect size="sm" value={v.satellite} aria-label="衛星" onChange={(e) => set({ satellite: e.target.value, sensor: "", mode: "" })}>
            <NativeSelectOption value="">（選択）</NativeSelectOption>
            {Object.keys(sats).map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
            {v.satellite && !(v.satellite in sats) ? <NativeSelectOption value={v.satellite}>{v.satellite}</NativeSelectOption> : null}
          </NativeSelect>
          {sensors.length ? (
            <NativeSelect size="sm" value={v.sensor} aria-label="センサー" onChange={(e) => set({ sensor: e.target.value, mode: "" })}>
              <NativeSelectOption value="">（全センサー）</NativeSelectOption>
              {sensors.map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
            </NativeSelect>
          ) : null}
          {modes.length ? (
            <NativeSelect size="sm" value={v.mode} aria-label="モード" onChange={(e) => set({ mode: e.target.value })}>
              <NativeSelectOption value="">（全モード）</NativeSelectOption>
              {modes.map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
            </NativeSelect>
          ) : null}
        </FieldRow>
      )}
      <FieldRow label="理由">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={v.reason} aria-label="理由" placeholder="姿勢制御の不具合、電力不足、計画停止 など" onChange={(e) => set({ reason: e.target.value })} />
      </FieldRow>
      <FieldRow label="発生日時">
        <Input className="h-7 w-40 text-xs" value={times.start} aria-label="発生日時" onChange={(e) => setTimes({ ...times, start: e.target.value })} />
      </FieldRow>
      <FieldRow label="復旧見込み" note="空欄は未定">
        <Input className="h-7 w-40 text-xs" value={times.expected} aria-label="復旧見込み" placeholder="未定" onChange={(e) => setTimes({ ...times, expected: e.target.value })} />
      </FieldRow>
      {value.id ? (
        <FieldRow label="復旧日時">
          <Input className="h-7 w-40 text-xs" value={times.recovered} aria-label="復旧日時" placeholder="（未復旧）" onChange={(e) => setTimes({ ...times, recovered: e.target.value })} />
        </FieldRow>
      ) : null}
      <FieldRow label="影響">
        <Check checked={v.stop} onChange={(x) => set({ stop: x })}>{v.forSystem ? "受付停止" : "撮像停止"}</Check>
        {!v.forSystem ? <Check checked={v.noNight} onChange={(x) => set({ noNight: x })}>夜間は撮像不可</Check> : null}
      </FieldRow>
      <FieldRow label="使用不可の方向">
        {directions.map(([role, label]) => (
          <Check key={role} checked={v.closed.includes(role)} onChange={(x) => set({ closed: x ? [...v.closed, role] : v.closed.filter((r) => r !== role) })}>{label}</Check>
        ))}
      </FieldRow>
      <div className="flex flex-wrap gap-x-3 gap-y-1 pl-1">{shown.map(([role, label, unit, whole]) => limit(role, label, unit, whole))}</div>
      <FieldRow label="その他の影響">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={v.other} aria-label="その他の影響" placeholder="計算には使用せず、注意として表示（画質の低下など）" onChange={(e) => set({ other: e.target.value })} />
      </FieldRow>
      <FieldRow label="メモ">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={v.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} />
      </FieldRow>
      <Bar>
        <Button size="sm" className="saveOutage" disabled={busy || Boolean(wrong)} onClick={() => onSave({ ...v, ...Object.fromEntries(readLimits.map((x) => [x.role, x.value])), start: parsed.start ?? null, expected: parsed.expected ?? null, recovered: parsed.recovered ?? null })}>保存</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>取消</Button>
        {wrong ? <Note>{wrong}</Note> : null}
      </Bar>
    </div>
  );
}

export function OutageInput({ state, wall, call }: InputProps) {
  const canSave = state.canSave === true && !wall;
  const [list, setList] = useState<OutageValue[]>((state.outages as OutageValue[] | undefined) ?? []);
  const [count, setCount] = useState(Number(state.count ?? 0));
  const [recovered, setRecovered] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const latest = useRef(chosen);
  latest.current = chosen;
  const [editing, setEditing] = useState<OutageValue | null>(null);
  const [sure, setSure] = useState(false);
  const [said, setSaid] = useState("");
  const act = useAct();
  const seen = written.value.at;
  const read = () => act.run(async () => {
    const v = await call<Listed>("list", { recovered });
    setList(v.outages);
    setCount(v.count);
    // 読む間に付けた・外したチェックを、頼んだときのものに戻さない（違う障害を復旧・削除してしまう）
    const there = (id: string) => v.outages.some((o) => o.id === id);
    if ([...latest.current].some((id) => !there(id))) setSure(false);
    setChosen((now) => new Set([...now].filter(there)));
  });
  useEffect(() => { void read(); }, [recovered, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = (v: { said: string }) => {
    setSaid(v.said);
    status(`衛星の障害情報: ${v.said}`);
    setSure(false);
    // 衛星の状況のパネル（基礎情報の障害）も読み直す
    void masters.load(["satellite"]);
  };
  const picked = list.filter((o) => o.id && chosen.has(o.id));
  const save = (o: OutageValue) => void act.run(async () => {
    done(await call<{ said: string }>("save", { outage: editing?.id ? { id: editing.id, ...changesOf(o, editing) } : o }));
    setEditing(null);
  });
  const recover = () => void act.run(async () => done(await call<{ said: string }>("recover", { ids: picked.map((o) => o.id) })));
  const remove = () => void act.run(async () => {
    done(await call<{ said: string }>("delete", { ids: picked.map((o) => o.id) }));
    setChosen(new Set());
  });
  const open = list.filter((o) => o.open).length;
  return (
    <div className="outageInput flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Bar>
        <Check checked={recovered} onChange={setRecovered}>復旧済みも表示</Check>
        <Button size="xs" variant="ghost" disabled={act.busy} onClick={() => void read()} title="障害情報の表の最新を取得"><RefreshCwIcon />最新を取得</Button>
        <Note className="outageCount">未復旧の障害 {open} 件（全 {count} 件）</Note>
      </Bar>
      <ul className="outageList min-h-0 flex-1 overflow-auto rounded border">
        {list.map((o) => (
          <li key={o.id} data-outage={o.id} className="flex items-start gap-1.5 border-b px-1.5 py-1 text-xs last:border-b-0">
            {canSave ? (
              <Check checked={chosen.has(o.id ?? "")} label={`選択 ${o.target}`} onChange={(x) => {
                const next = new Set(chosen);
                if (x) next.add(o.id ?? "");
                else next.delete(o.id ?? "");
                setChosen(next);
                setSure(false);
              }} />
            ) : null}
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium">{o.forSystem ? `システム: ${o.system}` : o.target}</span>
                <Badge variant="outline" className="outageStatus h-4 px-1 text-[10px]" style={{ color: STATUS_TONE[o.status ?? ""], borderColor: STATUS_TONE[o.status ?? ""] }}>{o.status}</Badge>
              </div>
              <span className="text-muted-foreground">{o.impacts}{o.reason ? `（${o.reason}）` : ""}</span>
              <span className="text-muted-foreground">発生 {when(o.start)}{o.recovered ? `・復旧 ${when(o.recovered)}` : o.expected ? `・見込み ${when(o.expected)}` : "・見込み 未定"}</span>
            </div>
          </li>
        ))}
        {!list.length && !act.busy ? <li className="px-1.5 py-1 text-xs text-muted-foreground">{recovered ? "障害なし" : "未復旧の障害なし"}</li> : null}
      </ul>
      {canSave && !editing ? (
        <Bar>
          <Button size="sm" variant="outline" className="addOutage" disabled={act.busy} onClick={() => setEditing(blankOutage(Date.now()))}><PlusIcon />新規</Button>
          <Button size="sm" variant="outline" disabled={act.busy || picked.length !== 1} onClick={() => setEditing(picked[0])}>編集</Button>
          <Button size="sm" variant="outline" className="recoverOutage" disabled={act.busy || !picked.some((o) => !o.recovered)} title="選択した障害の復旧日時を現在の日時に設定" onClick={recover}>復旧</Button>
          {sure
            ? <Button size="sm" variant="destructive" className="deleteOutage" disabled={act.busy || !picked.length} onClick={remove}>{picked.length} 件を削除</Button>
            : <Button size="sm" variant="ghost" disabled={act.busy || !picked.length} title="誤って登録した障害を削除（復旧した障害は削除せず「復旧」を使用）" onClick={() => setSure(true)}>削除…</Button>}
          {act.busy ? <Spinner /> : null}
        </Bar>
      ) : null}
      {editing ? <OutageForm value={editing} state={state} busy={act.busy} onSave={save} onCancel={() => { setEditing(null); act.setError(""); }} /> : null}
      {said ? <Note className="outageSaid">{said}</Note> : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {!canSave && !wall ? <Note className="text-[11px]">登録・復旧・削除は撮像計画の担当の機能</Note> : null}
    </div>
  );
}
