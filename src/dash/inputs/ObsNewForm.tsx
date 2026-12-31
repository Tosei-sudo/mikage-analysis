// 入力「観測記録の作成」のフォーム: 場所・状態・分類・個体・活動・確度・大きさ・備考と、下の「保存」「取消」。
import { CrosshairIcon, MapPinIcon, MonitorIcon, RulerIcon, Undo2Icon, XIcon } from "lucide-react";
import { Bar, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { titleOf } from "../../obs/title";
import * as dr from "../drawn";
import * as rec from "../recording";
import { Choices } from "./ObsNewChoices";
import { Guide } from "./ObsNewGuide";
import type { AiResult } from "./obs-new-ai";
import { type Around, type Candidate, type Form, type KindInfo, type Seen, SEEN_WORD, kindAt, levelsOf } from "./obs-new";

export function FormFields({ id, f, set, info, kinds, confidences, reasons, keeps, off, seen, from, going, owner, first, save, same }: {
  id: string; f: Form; set: (patch: Partial<Form>) => void; info: KindInfo | null; kinds: string[]; confidences: string[]; reasons: string[]; keeps: Around["keeps"]; off: boolean;
  /** もとにした AI の結果。 */
  from: AiResult | null;
  seen: { candidates: Candidate[]; area: string }; going: number; owner: string; first: boolean; save: () => void; same: (c: Candidate) => void;
}) {
  const levels = levelsOf(kinds, f.kind);
  const list = `obsNewMembers-${owner}`;
  const here = f.seen === "present";
  const clickOn = rec.clicking.value;
  const asking = dr.drawAsk.value?.owner === owner;
  const size = (key: "length" | "width" | "heading", label: string, unit: string) => (
    <label className="inline-flex items-center gap-1 text-xs">
      {label}<Input className="h-7 w-16 text-xs" inputMode="decimal" value={f[key]} aria-label={`${label}（${unit}）`} disabled={off} onChange={(e) => set({ [key]: e.target.value })} />{unit}
    </label>
  );
  return (
    <form id={id} className="obsNewForm flex flex-col gap-1" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <FieldRow label="場所" labelWidth="4.5rem">
        {going ? (
          <>
            <span className="obsNewPoints font-medium">{going} 点目まで</span>
            <Button type="button" size="xs" onClick={() => rec.settle()} title="指定済みの点のみで確定（Enter）">確定</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => rec.back()} title="最後の 1 点を戻す（Esc）"><Undo2Icon />1 点戻す</Button>
          </>
        ) : (
          <span className="obsNewPlace">{f.at ? `${f.at[0].toFixed(5)}, ${f.at[1].toFixed(5)}` : "未定"}</span>
        )}
        {first && !going ? (
          <Button type="button" size="xs" variant={clickOn ? "default" : "outline"} className="obsNewClick" disabled={off} onClick={() => (clickOn ? rec.stop() : (rec.clicking.value = true))}
            title="「画像を見る」で対象物を押す（後端 → 前端 → 側面）">
            <RulerIcon />{f.at ? "画像で測り直す" : "画像で測る"}
          </Button>
        ) : null}
        <Button type="button" size="xs" variant={asking ? "default" : "ghost"} disabled={off} onClick={() => dr.askDraw(owner, "point", "観測記録の場所")} title="ダッシュボードの地図のパネルをクリックして指定（画像を表示できない場合）">
          <MapPinIcon />地図で指定
        </Button>
        {f.at ? <Button type="button" size="icon-xs" variant="ghost" aria-label="画像で表示" title="画像で表示" onClick={() => rec.look({ lon: f.at![0], lat: f.at![1], length: Number(f.length) || null })}><CrosshairIcon /></Button> : null}
      </FieldRow>
      {from ? (
        <Note className="obsNewFrom rounded-md border border-purple-600/30 bg-purple-600/5 px-1.5 py-0.5 [overflow-wrap:anywhere]">
          {`AI の結果から: ${from.origin}`}{from.problem && !f.kind ? `。AI のクラス「${from.called || from.cls}」は分類体系になし（分類を選択）` : ""}
        </Note>
      ) : null}
      {seen.area ? <Notice tone="warn" quiet>不可範囲の中（{seen.area}）</Notice> : null}
      {seen.candidates.length && !f.source && !f.edit ? (
        <div className="obsNewSame rounded-md border border-warning/50 bg-warning/10 p-1.5">
          <div className="text-xs font-semibold">同一候補（選択すると継続）</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {seen.candidates.slice(0, 6).map((c) => (
              <Button key={c.objectId} type="button" size="xs" variant="outline" className="h-auto max-w-full py-0.5 text-left whitespace-normal" disabled={off || c.here} onClick={() => same(c)}
                title={`${c.imageName}\n${c.reasons.join("・")}`}>
                <b>{titleOf(c.kind, c.name)}</b>{c.reasons.slice(0, 3).join("・")}{c.here ? "（この画像に記録済み）" : ""}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {f.source || f.edit ? (
        <FieldRow label="状態" labelWidth="4.5rem" note={f.seen === "gone" && !f.edit ? "活動は記録なし。備考は新しく入力した内容のみ" : undefined}>
          <SeenChoice f={f} set={set} reasons={reasons} unseen={keeps.unseen} off={off} />
        </FieldRow>
      ) : null}
      <div className="rounded-md border-l-4 border-primary/70 bg-primary/5 px-2 py-1">
        <FieldRow label="分類（必須）" labelWidth="4.5rem">
          <div className="obsNewKind flex min-w-0 flex-col gap-1">
            {levels.map((l, i) => (
              <Choices key={i} label={`分類 ${i + 1} 段目`} options={l.options} value={l.chosen} disabled={off}
                set={(v) => { const kind = v ? kindAt(f.kind, i, v) : kindAt(f.kind, i, l.chosen); set({ kind }); }} />
            ))}
            {!kinds.length ? <Note>分類体系なし（管理者に連絡）</Note> : null}
            <div className="empty:hidden"><Guide kind={f.kind} name={f.object} /></div>
          </div>
        </FieldRow>
        <FieldRow label={info?.nameLabel || "個体"} labelWidth="4.5rem">
          <Input className="h-7 min-w-0 flex-1 text-xs" list={list} value={f.object} placeholder="名前（判明している場合）" aria-label="個体の名前" disabled={off} onChange={(e) => set({ object: e.target.value })} />
          <datalist id={list}>{(info?.members ?? []).map((m) => <option key={m} value={m} />)}</datalist>
        </FieldRow>
      </div>
      {here ? (
        <div className="rounded-md border-l-4 border-orange-500/70 bg-orange-500/5 px-2 py-1">
          <FieldRow label="活動" labelWidth="4.5rem">
            {info?.activities.length ? <Choices label="活動" options={info.activities.includes(f.activity) || !f.activity ? info.activities : [...info.activities, f.activity]} value={f.activity} disabled={off}
              set={(v) => set({ activity: v === f.activity ? "" : v })} /> : <Note>{f.kind ? "この分類の活動なし" : "分類を選択すると表示"}</Note>}
          </FieldRow>
        </div>
      ) : null}
      {confidences.length ? (
        <FieldRow label="確度" labelWidth="4.5rem"><Choices label="確度" options={confidences} value={f.confidence} disabled={off} set={(v) => set({ confidence: v === f.confidence ? "" : v })} /></FieldRow>
      ) : null}
      <FieldRow label="大きさ" labelWidth="4.5rem">{size("length", "長さ", "m")}{size("width", "幅", "m")}{size("heading", "向き", "°")}
        {keeps.quantity && here ? (
          <label className="ml-2 inline-flex items-center gap-1 text-xs">数量<Input className="h-7 w-14 text-xs" inputMode="numeric" value={f.quantity} aria-label="数量" placeholder="1" disabled={off} onChange={(e) => set({ quantity: e.target.value })} /></label>
        ) : null}
      </FieldRow>
      {f.building ? (
        <FieldRow label="建物" labelWidth="4.5rem">
          <span className="obsNewBuilding min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{f.building.label}</span>
          <Button type="button" size="icon-xs" variant="ghost" aria-label="建物を解除" disabled={off} onClick={() => set({ building: null })}><XIcon /></Button>
        </FieldRow>
      ) : null}
      <FieldRow label="備考" labelWidth="4.5rem"><Textarea rows={1} className="min-h-8 text-xs" value={f.note} aria-label="備考" disabled={off} onChange={(e) => set({ note: e.target.value })} /></FieldRow>
    </form>
  );
}

function SeenChoice({ f, set, reasons, unseen, off }: { f: Form; set: (patch: Partial<Form>) => void; reasons: string[]; unseen: boolean; off: boolean }) {
  return (
    <>
      <Choices label="状態" options={(["present", "gone", ...(unseen ? ["unseen" as const] : [])] as Seen[]).map((s) => SEEN_WORD[s])} value={SEEN_WORD[f.seen]} disabled={off}
        set={(v) => set({ seen: (Object.keys(SEEN_WORD) as Seen[]).find((s) => SEEN_WORD[s] === v) ?? "present" })} />
      {f.seen === "unseen" ? (
        <NativeSelect size="sm" value={f.reason || reasons[0] || ""} aria-label="不可の理由" disabled={off} onChange={(e) => set({ reason: e.target.value })}>
          {(reasons.includes(f.reason) || !f.reason ? reasons : [f.reason, ...reasons]).map((r) => <NativeSelectOption key={r} value={r}>{r}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
    </>
  );
}

/** フォームの下のボタン。off: 保存できない（problem: そのわけ）。 */
export function FormBar({ id, f, busy, off, problem, typed, cancel, openInQgis }: {
  id: string; f: Form; busy: boolean; off: boolean; problem: string; typed: boolean; cancel: () => void; openInQgis: (record: string) => void;
}) {
  const { edit } = f;
  return (
    <Bar>
      <Button type="submit" form={id} size="sm" className="saveObsNew" disabled={off} title={problem}>
        {busy ? <Spinner /> : null}{edit ? "更新" : f.source && f.seen === "present" ? "継続として保存" : "保存"}
      </Button>
      <Button size="sm" variant="outline" className="cancelObsNew" disabled={!typed && !edit && !f.source && !f.found} onClick={cancel}>取消</Button>
      {edit ? <Button size="sm" variant="ghost" onClick={() => openInQgis(edit.id)} title="QGIS の観測記録でこの記録を開く（削除・可動部など）"><MonitorIcon />QGIS で開く</Button> : null}
      {f.at && problem ? <Note className="obsNewProblem">{problem}</Note> : null}
    </Bar>
  );
}
