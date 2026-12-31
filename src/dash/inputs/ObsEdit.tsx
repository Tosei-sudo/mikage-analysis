// 入力「観測記録の直し」: 選んだ観測記録（表・地図・動静表 …）の種別・活動・確度・数量・備考を、観測記録の「一括編集」と同じ決まりで
// 直す（消失の記録は活動なし、ほかの人が先に直した記録は上書きしない）。個体（対象物の名前）は 1 つの対象物の記録を選んだときだけ
// （その対象物の記録すべて: 観測記録の「名前の変更」と同じ）。位置・向き・長さ・新しい記録は「観測記録の作成」（ObsNew.tsx）か QGIS で。
// 書くのは MIKAGE（mikage/input/obs_edit/records・save。観測記録のドックの順番待ちを通る）。
import { useEffect, useRef, useState } from "react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri";
import { written } from "../input-api";
import { type InputProps, useAct } from "./common";
import { changeOf, quantityOk, sameTarget } from "./forms";

interface Rec {
  id: string;
  name: string;
  kind: string;
  activity: string;
  confidence: string;
  quantity: number | null;
  note: string;
  present: boolean;
  unseen: string;
}
interface Records {
  records: Rec[];
  missing: number;
  activities: Record<string, string[]>;
  members: string[];
  things: number;
}

/** 変えない（選ぶ欄の先頭）。 */
const KEEP = "";

export function ObsEditInput({ state, wall, targets, call }: InputProps) {
  const ids = targets.map((t) => t.id);
  const key = ids.join("\n");
  const kinds = (state.kinds as string[] | undefined) ?? [];
  const confidences = (state.confidences as string[] | undefined) ?? [];
  const [read, setRead] = useState<{ key: string; v: Records } | null>(null);
  const [kind, setKind] = useState(KEEP);
  const [activity, setActivity] = useState(KEEP);
  const [confidence, setConfidence] = useState(KEEP);
  const [quantity, setQuantity] = useState("");
  const [name, setName] = useState("");
  const [noteOn, setNoteOn] = useState(false);
  const [note, setNote] = useState("");
  /** 「書き換え」で入れた、その記録の今の備考（直していなければ、別の記録へは持ち越さない）。 */
  const filled = useRef("");
  const before = useRef(ids);
  /** 今の対象（保存の答えが届いたとき、もう別の記録を選んでいれば、その入力を消さない）。 */
  const now = useRef(key);
  now.current = key;
  const [said, setSaid] = useState("");
  const act = useAct();
  const seen = written.value.at;
  // 選び直したら、前の記録の内容は出さない（保存は今の選択に対して行う）
  const got = read?.key === key ? read.v : null;
  const load = (k = kind) => {
    if (ids.length) void act.read(() => call<Records>("records", { ids, ...(k ? { kind: k } : {}) }), (v) => setRead({ key, v }));
  };
  const clearNote = () => {
    setNoteOn(false);
    setNote("");
    filled.current = "";
  };
  const clear = () => {
    setKind(KEEP);
    setActivity(KEEP);
    setConfidence(KEEP);
    setQuantity("");
    setName("");
    clearNote();
  };
  useEffect(() => {
    // 別の記録を選んだら入力を空に。同じ記録を含めて選択を広げた・狭めたときは残す（個体と、直していない備考は記録ごとなので空に）
    if (!sameTarget(before.current, ids)) clear();
    else if (before.current.join("\n") !== key) {
      setName("");
      if (note === filled.current) clearNote();
    }
    before.current = ids;
    setSaid("");
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => load(), [key, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // 種別を変えたら、その種別の活動を読む（活動は種別ごと）
    setActivity(KEEP);
    if (kind && got && !(kind in got.activities)) load(kind);
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const recs = got?.records ?? [];
  const sameKind = recs.length && recs.every((r) => r.kind === recs[0].kind) ? recs[0].kind : "";
  const activities = got?.activities[kind || sameKind] ?? [];
  const one = got?.things === 1;
  const change = changeOf({ kind, activity, confidence, quantity, name: one ? name : "", note: noteOn ? note : null });
  const badQuantity = !quantityOk(quantity);
  /** 今の入力（保存の答えが届いたとき、送ったままかを比べる）。 */
  const latest = useRef("");
  latest.current = JSON.stringify(change);
  const save = () => void act.run(async () => {
    const sent = latest.current;
    const v = await call<{ said: string; saved: number; missing: number }>("save", { ids, set: change });
    status(`観測記録の編集: ${v.said}`);
    if (now.current !== key) return;
    setSaid(v.said);
    // 答えを待つ間に入力を直していれば残す
    if (latest.current === sent) clear();
  });
  const select = (value: string, set: (v: string) => void, options: string[], label: string, disabled = false) => (
    <NativeSelect size="sm" value={value} aria-label={label} disabled={wall || disabled} onChange={(e) => set(e.target.value)}>
      <NativeSelectOption value={KEEP}>（変更なし）</NativeSelectOption>
      {options.map((o) => <NativeSelectOption key={o} value={o}>{o}</NativeSelectOption>)}
    </NativeSelect>
  );
  return (
    <div className="obsEditInput flex flex-col gap-1.5 text-sm">
      {!got && act.busy ? <Spinner /> : null}
      {got ? (
        <>
          <Note className="obsEditCount">
            選択中 {recs.length} 件（対象物 {got.things}）{got.missing ? `。見つからない記録 ${got.missing} 件（削除済みか、保存先が別）` : ""}
          </Note>
          <ul className="obsEditRecords max-h-28 overflow-auto rounded border">
            {recs.map((r) => (
              <li key={r.id} data-record={r.id} className="flex items-center gap-1.5 border-b px-1.5 py-0.5 text-xs last:border-b-0">
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-medium" title={r.id}>{r.name || r.id}</span>
                <span className="text-muted-foreground">{[r.kind, r.activity, r.confidence].filter(Boolean).join("・")}</span>
                {!r.present ? <Badge variant="outline" className="h-4 px-1 text-[10px]">{r.unseen ? "不可" : "消失"}</Badge> : null}
              </li>
            ))}
          </ul>
          <FieldRow label="種別">{select(kind, setKind, kinds, "種別")}</FieldRow>
          <FieldRow label="活動" note={!kind && !sameKind ? "種別の異なる記録を選択中: 種別を選択すると、その活動から選択可能" : undefined}>
            {select(activity, setActivity, activities, "活動", !activities.length)}
          </FieldRow>
          <FieldRow label="確度">{select(confidence, setConfidence, confidences, "確度")}</FieldRow>
          {state.quantity === true ? (
            <FieldRow label="数量" note={badQuantity ? "数量は 1 以上の整数で入力" : undefined}>
              <Input className="h-7 w-24 text-xs" inputMode="numeric" value={quantity} placeholder="（変更なし）" aria-label="数量" disabled={wall} onChange={(e) => setQuantity(e.target.value)} />
            </FieldRow>
          ) : null}
          <FieldRow label="個体" note={one ? "その対象物のすべての記録の名前（同定）" : "個体は 1 つの対象物の記録を選択した場合のみ入力可能"}>
            <Input className="h-7 min-w-0 flex-1 text-xs" list="obsEditMembers" value={name} placeholder={one ? recs[0]?.name ?? "" : "（変更なし）"} aria-label="個体"
              disabled={wall || !one} onChange={(e) => setName(e.target.value)} />
            <datalist id="obsEditMembers">{(got.members ?? []).map((m) => <option key={m} value={m} />)}</datalist>
          </FieldRow>
          <FieldRow label="備考">
            <Check checked={noteOn} disabled={wall} onChange={(v) => {
              setNoteOn(v);
              if (v && !note && recs.length === 1) setNote(filled.current = recs[0].note);
            }}>書き換え</Check>
          </FieldRow>
          {noteOn ? <Textarea rows={2} value={note} aria-label="備考" disabled={wall} placeholder="（空欄にすると備考を削除）" onChange={(e) => setNote(e.target.value)} /> : null}
          <Bar>
            <Button size="sm" className="saveObsEdit" disabled={wall || act.busy || !recs.length || !Object.keys(change).length || badQuantity} onClick={save}>
              {act.busy ? <Spinner /> : null}{recs.length} 件を保存
            </Button>
            <Note className="obsEditSaid">{said}</Note>
          </Bar>
        </>
      ) : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      <Note className="text-[11px]">位置・向き・長さの変更と新しい記録の作成は、入力「観測記録の作成」か QGIS の観測記録を使用（不可範囲は QGIS）</Note>
    </div>
  );
}
