// 入力「撮像依頼（簡易）」: 臨時の撮像依頼（期間内 1 回）を手元で作って保存。範囲は地図のパネルで描くか、共有の関心地域を選ぶ（名前・形・
// 担当のチーム・重要度は「地域から…」と同じに地域から）。衛星は撮像計画と同じ木（種別 ▸ シリーズ ▸ 衛星 ▸ モード）。保存は撮像依頼の
// 「新規」と同じ（承認制のチームでは申請中、まとめ役は有効。申請を記録）。そのほかの条件と、依頼を直すのは QGIS の撮像依頼で。
// 書くのは MIKAGE（mikage/input/request/teams・save）。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, EraserIcon, MoveIcon, PenLineIcon, PlusIcon, XIcon } from "lucide-react";
import { Bar, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri.js";
import { askDraw, askEdit, closedRings, drawAsk, drawnOf, forget, hasShape, partsOf, setDrawn, shapeText } from "../drawn";
import * as masters from "../masters";
import { type InputProps, useAct } from "./common";
import { sentShape } from "./Linked";
import { type SatNode, addDays, leavesOf, satText, unlessTyped } from "./forms";

interface Teams {
  groups: string[];
  group: string;
  noGroup: boolean;
  approval: Record<string, boolean>;
  table: boolean;
}

function SatTree({ nodes, keys, set, disabled, depth = 0 }: { nodes: SatNode[]; keys: Set<string>; set: (k: Set<string>) => void; disabled: boolean; depth?: number }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <ul className={depth ? "pl-4" : ""}>
      {nodes.map((n) => {
        const leaves = leavesOf(n);
        const on = leaves.filter((k) => keys.has(k)).length;
        const opened = open[n.key] ?? depth === 0;
        const toggle = (v: boolean) => {
          const next = new Set(keys);
          leaves.forEach((k) => (v ? next.add(k) : next.delete(k)));
          set(next);
        };
        return (
          <li key={n.key} data-sat={n.key}>
            <div className="flex items-center gap-1 py-px text-xs">
              {n.children ? (
                <button type="button" className="text-muted-foreground" aria-label={opened ? "閉じる" : "開く"} onClick={() => setOpen({ ...open, [n.key]: !opened })}>
                  {opened ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
                </button>
              ) : <span className="w-3.5" />}
              <label className="inline-flex cursor-pointer items-center gap-1">
                <Checkbox checked={on === leaves.length ? true : on ? "indeterminate" : false} disabled={disabled} aria-label={n.name} onCheckedChange={(v) => toggle(v === true)} />
                {n.name}
              </label>
            </div>
            {n.children && opened ? <SatTree nodes={n.children} keys={keys} set={set} disabled={disabled} depth={depth + 1} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RequestInput({ p, state, wall, call }: InputProps) {
  const owner = `request:${p.id}`;
  const stores = (state.stores as string[] | undefined) ?? [];
  const tree = (state.satellites as SatNode[] | undefined) ?? [];
  const kinds = (state.kinds as string[] | undefined) ?? [];
  const levels = (state.levels as string[] | undefined) ?? [];
  const today = String(state.today ?? new Date().toISOString().slice(0, 10));
  const [store, setStore] = useState(String(state.store ?? stores[0] ?? ""));
  const [teams, setTeams] = useState<Teams>({
    groups: (state.groups as string[]) ?? [], group: String(state.group ?? ""), noGroup: state.noGroup === true,
    approval: (state.approval as Record<string, boolean>) ?? {}, table: state.table === true,
  });
  const [name, setName] = useState("");
  const [by, setBy] = useState<"draw" | "area">("draw");
  const [areaText, setAreaText] = useState("");
  const [group, setGroup] = useState(String(state.group ?? ""));
  const [kind, setKind] = useState(kinds[0] ?? "任意");
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 7));
  const [level, setLevel] = useState(String(state.level ?? "中"));
  const [sats, setSats] = useState<Set<string>>(new Set());
  const [no, setNo] = useState("");
  const [note, setNote] = useState("");
  const [said, setSaid] = useState("");
  const act = useAct();
  const canSave = state.canSave !== false && !wall;
  useEffect(() => {
    if (state.areas === true) void masters.load(["area"]);
    return () => forget(owner);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 日付が変わったら、期間が既定のままなら新しい今日から
  const day = useRef(today);
  useEffect(() => {
    if (start === day.current && end === addDays(day.current, 7)) {
      setStart(today);
      setEnd(addDays(today, 7));
    }
    day.current = today;
  }, [today]); // eslint-disable-line react-hooks/exhaustive-deps
  const changeStore = (label: string) => {
    setStore(label);
    void act.run(async () => {
      const v = await call<Teams>("teams", { store: label });
      setTeams(v);
      setGroup(v.group);
    });
  };
  const shape = drawnOf(owner);
  const how = drawAsk.value?.owner === owner ? drawAsk.value.how : null;
  const areas = useMemo(() => (masters.areas.value?.areas ?? []).filter((a) => a.active && a.id), [masters.areas.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const area = by === "area" ? areas.find((a) => areaText.trim() && (a.id === areaText.trim() || `${a.name}（${a.id}）` === areaText.trim() || a.name === areaText.trim())) ?? null : null;
  const where = by === "draw" ? (hasShape(shape) ? { rings: closedRings(shape!) } : null) : area ? { namedAreaId: area.id } : null;
  const save = () => void act.run(async () => {
    const clear = sentShape(owner);
    const v = await call<{ said: string; id: string; status: string; satellites: string }>("save", {
      store, name, group, kind, start, end, level, satellites: [...sats], managementNo: no, note, area: where ?? {},
    });
    setSaid(`${v.said}（${v.id}）`);
    status(`撮像依頼: ${v.said}`);
    // 同じ依頼を続けて保存しないように、この依頼だけのものを空に（チーム・種別・期間・衛星は次の依頼でも使う）
    setName(unlessTyped(name, ""));
    setAreaText(unlessTyped(areaText, ""));
    setNo(unlessTyped(no, ""));
    setNote(unlessTyped(note, ""));
    clear();
  });
  const needs = teams.approval[group] === true;
  return (
    <div className="requestInput flex flex-col gap-1 text-sm">
      {stores.length > 1 ? (
        <FieldRow label="保存先">
          <NativeSelect size="sm" value={store} aria-label="保存先" onChange={(e) => changeStore(e.target.value)}>
            {stores.map((s) => <NativeSelectOption key={s} value={s}>{s}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="名前">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={name} aria-label="依頼の名前" disabled={wall}
          placeholder={by === "area" ? "（空なら地域の名前）" : "港の様子 など"} onChange={(e) => setName(e.target.value)} />
      </FieldRow>
      <FieldRow label="範囲">
        <NativeSelect size="sm" value={by} aria-label="範囲の決め方" disabled={wall} onChange={(e) => setBy(e.target.value as "draw" | "area")}>
          <NativeSelectOption value="draw">地図で描く</NativeSelectOption>
          {state.areas === true ? <NativeSelectOption value="area">共有の関心地域</NativeSelectOption> : null}
        </NativeSelect>
        {by === "draw" ? (
          <>
            <Button size="xs" variant={how === "new" ? "default" : "outline"} className="drawArea" disabled={wall} title="ダッシュボードの地図のパネルで範囲を描く（もう一度押すとやめる）"
              onClick={() => askDraw(owner, "polygon", "撮像依頼の範囲")}><PenLineIcon />{how === "new" ? "描いている…" : "地図で描く"}</Button>
            {hasShape(shape) ? (
              <>
                <Button size="xs" variant={how === "add" ? "default" : "ghost"} title="範囲をもう 1 か所（重なる部分は 1 つにまとめる）" disabled={wall} onClick={() => askDraw(owner, "polygon", "撮像依頼の範囲", true)}><PlusIcon />足す</Button>
                <Button size="xs" variant={how === "vertices" ? "default" : "ghost"} title="地図で頂点をドラッグで動かす・辺をドラッグで頂点を足す・ダブルクリックで頂点を消す" disabled={wall}
                  onClick={() => askEdit(owner, "vertices", "撮像依頼の範囲")}><MoveIcon />頂点を直す</Button>
                {partsOf(shape?.rings ?? []).length > 1 ? (
                  <Button size="xs" variant={how === "remove" ? "default" : "ghost"} title="地図で押した部分を外す" disabled={wall}
                    onClick={() => askEdit(owner, "remove", "撮像依頼の範囲")}><EraserIcon />部分を消す</Button>
                ) : null}
                <Button size="xs" variant="ghost" title="描いた範囲を消す" disabled={wall} onClick={() => setDrawn(owner, null)}><XIcon />消す</Button>
              </>
            ) : null}
            <Note className="drawnText">{shapeText(shape)}</Note>
          </>
        ) : (
          <>
            <Input className="h-7 min-w-0 flex-1 text-xs" list={`${owner}-areas`} value={areaText} aria-label="共有の関心地域" disabled={wall}
              placeholder="地域の名前か管理番号" onChange={(e) => setAreaText(e.target.value)} />
            <datalist id={`${owner}-areas`}>{areas.slice(0, 2000).map((a) => <option key={a.id} value={`${a.name}（${a.id}）`} />)}</datalist>
            {areaText && !area ? <Note>地域が見つからない</Note> : null}
          </>
        )}
      </FieldRow>
      {teams.table ? (
        <FieldRow label="チーム" note={needs ? "まとめ役の承認が必要なチーム（申請中で保存）" : undefined}>
          <NativeSelect size="sm" value={group} aria-label="チーム" disabled={wall} onChange={(e) => setGroup(e.target.value)}>
            {teams.noGroup ? <NativeSelectOption value="">（チームなし）</NativeSelectOption> : null}
            {teams.groups.map((g) => <NativeSelectOption key={g} value={g}>{g}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="種別">
        <NativeSelect size="sm" value={kind} aria-label="種別" disabled={wall} onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
        </NativeSelect>
        <span className="text-xs text-muted-foreground">重要度</span>
        <NativeSelect size="sm" value={level} aria-label="重要度" disabled={wall} onChange={(e) => setLevel(e.target.value)}>
          {levels.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="期間" note="期間内に 1 回（臨時）">
        <Input type="date" className="h-7 w-36 text-xs" value={start} aria-label="期間の始め" disabled={wall} onChange={(e) => setStart(e.target.value)} />
        <span className="text-xs">〜</span>
        <Input type="date" className="h-7 w-36 text-xs" value={end} aria-label="期間の終わり" disabled={wall} onChange={(e) => setEnd(e.target.value)} />
      </FieldRow>
      <FieldRow label="衛星" note={satText(tree, sats)}>
        {sats.size ? <Button size="xs" variant="ghost" disabled={wall} onClick={() => setSats(new Set())}>選択を外す</Button> : null}
      </FieldRow>
      {tree.length ? <div className="satTree max-h-36 overflow-auto rounded border px-1 py-0.5"><SatTree nodes={tree} keys={sats} set={setSats} disabled={wall} /></div> : <Note>衛星カタログなし（衛星は指定なし）</Note>}
      <FieldRow label="管理番号">
        <Input className="h-7 w-40 text-xs" value={no} aria-label="管理番号" disabled={wall} onChange={(e) => setNo(e.target.value)} />
      </FieldRow>
      <Textarea rows={2} value={note} aria-label="備考" placeholder="備考" disabled={wall} onChange={(e) => setNote(e.target.value)} />
      <Bar>
        <Button size="sm" className="saveRequest" disabled={!canSave || act.busy || !where || (!name.trim() && by !== "area")} onClick={save}>
          {act.busy ? <Spinner /> : null}{needs ? "申請" : "保存"}
        </Button>
        <Note className="requestSaid">{said || (!where ? "範囲を描くか、地域を選ぶ" : "")}</Note>
      </Bar>
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      <Note className="text-[11px]">角度・時刻・繰り返しなどの条件と、依頼を直すのは QGIS の撮像依頼で</Note>
    </div>
  );
}
