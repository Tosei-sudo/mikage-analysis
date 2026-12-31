// 天気アイコン（ダッシュボードの設定の中）: 雲量の段ごとの文字と絵。SQL の CLOUD_ICON(雲量) が段の文字を返し、絵のある段は表・リスト・
// 詳細・文字・地図の点で絵にする。
import { useRef, useState } from "react";
import { ImagePlusIcon, PlusIcon, XIcon } from "lucide-react";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { status } from "../core/esri";
import { readImageFile } from "../icons/icons";
import { DEFAULT_SKY, MAX_SKY_STEPS, MAX_SKY_TEXT, SKY_ARTS, SKY_SETS, type SkyStep, artUrl, pictureOf, skyProblem, skyStepsOf } from "../icons/sky";
import { Num } from "./views/common";

/** 段のアイコン（絵か文字）。 */
const Face = ({ step }: { step: SkyStep }) => {
  const url = pictureOf(step);
  return url ? <img src={url} alt={step.text} className="size-5" draggable={false} /> : <span className="text-base leading-5">{step.text}</span>;
};

/** 今の段を短く（設定の行）。 */
export function SkySummary({ steps }: { steps: readonly SkyStep[] }) {
  return (
    <span className="skySummary flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
      {steps.map((s, i) => <span key={i} className="inline-flex items-center gap-1"><Face step={s} />{i < steps.length - 1 ? `${s.to} % まで` : steps.length > 1 ? "それより上" : "すべて"}</span>)}
    </span>
  );
}

/** 段を変える。決めたら onApply（はじめの段と同じなら undefined）。 */
export function SkyDialog({ value, onApply, onClose }: { value: readonly SkyStep[]; onApply: (v: SkyStep[] | undefined) => void; onClose: () => void }) {
  const [steps, setSteps] = useState<SkyStep[]>(() => value.map((s) => ({ ...s })));
  const file = useRef<HTMLInputElement>(null);
  const [at, setAt] = useState(0);
  const last = steps.length - 1;
  const put = (list: SkyStep[]) => setSteps(list.map((s, i) => (i === list.length - 1 ? { ...s, to: 100 } : s)));
  const set = (i: number, patch: Partial<SkyStep>) => put(steps.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const bad = steps.map((_s, i) => skyProblem(steps, i));
  const add = () => {
    const low = last > 0 ? steps[last - 1].to : 0;
    const taken = new Set(steps.map((s) => s.text));
    const text = ["🌥️", "☁️", "⛅", "🌤️", "☀️"].find((t) => !taken.has(t)) ?? "";
    put([...steps.slice(0, last), { to: Math.round((low + 100) / 2), text }, steps[last]]);
  };
  const load = async (f: File | undefined) => {
    if (!f) return;
    try {
      set(at, { image: await readImageFile(f), art: undefined });
    } catch (e) {
      status((e as Error).message, "bad");
    }
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="skyDialog max-h-[90vh] overflow-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>天気アイコン</DialogTitle>
          <DialogDescription>SQL の CLOUD_ICON(雲量) が返す文字を、雲量の段ごとに設定。絵を選択すると、表・リスト・詳細・文字のパネルと地図の点では絵で表示（書き出した表では文字）</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <Note>段の組</Note>
            {SKY_SETS.map(([label, set]) => <Button key={label} variant="outline" size="xs" className="skySet" onClick={() => setSteps(set.map((s) => ({ ...s })))}>{label}</Button>)}
          </div>
          {steps.map((s, i) => (
            <section key={i} className="skyStep flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border p-2" aria-label={`段 ${i + 1}`}>
              <span className="flex w-32 items-center gap-1.5 text-xs">
                {i < last ? <><Num value={s.to} max={99} step="1" int label="雲量の上限（%）" onChange={(v) => set(i, { to: v })} />% まで</> : last ? "それより上" : "すべて"}
              </span>
              <Input className="h-8 w-20 text-center" value={s.text} maxLength={MAX_SKY_TEXT} aria-label="文字" aria-invalid={Boolean(bad[i])} onChange={(e) => set(i, { text: e.target.value })} />
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="絵">
                <Button variant={!pictureOf(s) ? "secondary" : "ghost"} size="xs" aria-pressed={!pictureOf(s)} onClick={() => set(i, { art: undefined, image: undefined })}>文字で表示</Button>
                {SKY_ARTS.map(([id, label]) => (
                  <Button key={id} variant="ghost" size="icon-sm" className={cn("skyArt", !s.image && s.art === id && "bg-secondary ring-1 ring-ring")} title={label} aria-label={label} aria-pressed={!s.image && s.art === id}
                    onClick={() => set(i, { art: id, image: undefined })}><img src={artUrl(id)} alt="" className="size-5" draggable={false} /></Button>
                ))}
                <Button variant="ghost" size={s.image ? "icon-sm" : "xs"} className={cn("skyImage", s.image && "bg-secondary ring-1 ring-ring")} title="自分の画像（PNG・JPEG・SVG など。64 px 四方に縮小）" aria-label="自分の画像" aria-pressed={Boolean(s.image)}
                  onClick={() => { setAt(i); file.current?.click(); }}>{s.image ? <img src={s.image} alt="" className="size-5" draggable={false} /> : <><ImagePlusIcon />画像…</>}</Button>
              </div>
              <span className="flex-1" />
              <Button variant="ghost" size="icon-xs" aria-label={`段 ${i + 1} を削除`} disabled={steps.length < 2} onClick={() => put(steps.filter((_x, k) => k !== i))}><XIcon /></Button>
              {bad[i] ? <Note className="basis-full text-destructive">{bad[i]}</Note> : null}
            </section>
          ))}
          <input ref={file} type="file" accept="image/*" hidden aria-label="段の画像" onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ""; }} />
          <Button variant="outline" size="sm" className="self-start" disabled={steps.length >= MAX_SKY_STEPS} onClick={add}><PlusIcon />段を追加</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>取消</Button>
          <Button id="skyApply" disabled={bad.some(Boolean)} onClick={() => { onApply(skyStepsOf(steps)); onClose(); }}>決定</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 段（変えていなければ、はじめの段）。 */
export const skyOr = (v: SkyStep[] | undefined): readonly SkyStep[] => v ?? DEFAULT_SKY;
