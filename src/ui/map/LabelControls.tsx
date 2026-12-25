// 地図のラベルの欄（ダッシュボードの地図のパネル・重ねるレイヤーと、地図の画面で同じもの）。
import { useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, Note } from "@/components/app";
import { CELL_VALUE, LABEL_COLOR, LABEL_SIZE, columnOfLabel, labelOfColumn } from "../../map/labels";
import { LABEL_RESOLUTION } from "../../map/obs-marks";
import type { LabelSpec, LayerSpec } from "../../map/spec";

const SIZES: [number, string][] = [[10, "小"], [LABEL_SIZE, "中"], [15, "大"], [19, "特大"]];
/** 出す縮尺（1 画素の m。パネルの幅がおよそその広さになる縮尺）。 */
const FROM: [number, string][] = [[0, "いつも出す"], [400, "県の広さまで寄ったら"], [LABEL_RESOLUTION, "市の広さまで寄ったら"], [10, "港の広さまで寄ったら"]];
/** 選ぶ欄の値: 書式で決める・出さない・名前と活動（後の 2 つは観測記録の印だけ。ほかは "" が「なし」）。列は「c:列の名前」。 */
const FREE = "free";
const OFF = "off";
const NAME = "name";

/** ラベルの決め方（label）と、観測記録の印の名札の決め方（tag）。 */
export type Labelling = Pick<LayerSpec, "label" | "tag">;

export function LabelControls({ spec, columns, onChange }: {
  spec: LayerSpec; columns: string[]; onChange: (to: Labelling) => void;
}) {
  const l = spec.label;
  const grid = spec.draw === "grid";
  const obs = spec.draw === "obs";
  const one = l ? columnOfLabel(l.text) : null;
  // 書式の欄は、開いたら文字を消しても閉じない
  const [writing, setWriting] = useState(false);
  const free = Boolean(l) && (writing || (l!.text !== "" && one === null));
  const list = grid ? [CELL_VALUE] : one && !columns.includes(one) ? [one, ...columns] : columns;
  const put = (patch: Partial<LabelSpec>) => onChange({ label: { text: "", ...l, ...patch }, tag: undefined });
  const value = !l ? (obs && spec.tag) || "" : free ? FREE : one !== null ? `c:${one}` : obs ? OFF : "";
  return (
    <>
      <NativeSelect size="sm" value={value} aria-label="ラベル" onChange={(e) => {
        const v = e.target.value;
        setWriting(v === FREE);
        if (!v || v === NAME) onChange({ label: undefined, tag: v === NAME ? NAME : undefined });
        else if (v === OFF) onChange({ label: { text: "" }, tag: undefined });
        // 観測記録は多いので、列を選んだはじめは、名札と同じ縮尺から
        else put({ text: v === FREE ? l?.text || labelOfColumn(list[0] ?? "") : labelOfColumn(v.slice(2)), ...(obs && !l?.text ? { from: LABEL_RESOLUTION } : {}) });
      }}>
        <NativeSelectOption value="">{obs ? "分類名(名前)と活動（標準）" : "なし"}</NativeSelectOption>
        {obs ? <NativeSelectOption value={NAME}>名前と活動</NativeSelectOption> : null}
        {obs ? <NativeSelectOption value={OFF}>なし</NativeSelectOption> : null}
        {list.map((c) => <NativeSelectOption key={c} value={`c:${c}`}>{grid ? "マスの値" : c}</NativeSelectOption>)}
        <NativeSelectOption value={FREE}>書式で決める…</NativeSelectOption>
      </NativeSelect>
      {free ? <Input className="h-7 w-56 text-xs" value={l!.text} aria-label="ラベルの書式" spellCheck={false} placeholder={grid ? "{値} 件" : "{地名}（{件数} 件）"} onChange={(e) => put({ text: e.target.value })} /> : null}
      {l && (l.text || free) ? (
        <>
          <NativeSelect size="sm" value={String(l.size ?? LABEL_SIZE)} aria-label="ラベルの大きさ" onChange={(e) => put({ size: Number(e.target.value) === LABEL_SIZE ? undefined : Number(e.target.value) })}>
            {l.size && !SIZES.some(([n]) => n === l.size) ? <NativeSelectOption value={String(l.size)}>大きさ: {l.size} px</NativeSelectOption> : null}
            {SIZES.map(([n, t]) => <NativeSelectOption key={n} value={String(n)}>大きさ: {t}</NativeSelectOption>)}
          </NativeSelect>
          <span className="inline-flex items-center gap-0.5">
            <input type="color" className="h-6 w-8 shrink-0 cursor-pointer rounded border bg-transparent p-0" aria-label="ラベルの色" title="ラベルの色（決めなければ黒）" value={l.color || LABEL_COLOR} onChange={(e) => put({ color: e.target.value })} />
            {l.color ? <Button variant="ghost" size="icon-xs" aria-label="ラベルの色を戻す" title="黒に戻す" onClick={() => put({ color: undefined })}><XIcon /></Button> : null}
          </span>
          <NativeSelect size="sm" value={String(l.from ?? 0)} aria-label="ラベルを出す縮尺" onChange={(e) => put({ from: Number(e.target.value) || undefined })}>
            {l.from && !FROM.some(([n]) => n === l.from) ? <NativeSelectOption value={String(l.from)}>1 画素 {l.from} m まで寄ったら</NativeSelectOption> : null}
            {FROM.map(([n, t]) => <NativeSelectOption key={n} value={String(n)}>{t}</NativeSelectOption>)}
          </NativeSelect>
          <Check className="text-xs" checked={Boolean(l.all)} onChange={(v) => put({ all: v || undefined })}>重なっても出す</Check>
          {free ? <Note className="w-full">{grid ? "{値} がマスの値" : "{列名} で値を差し込む"}。\n で改行</Note> : null}
        </>
      ) : null}
    </>
  );
}
