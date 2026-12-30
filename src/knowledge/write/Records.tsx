// 観測記録から写真を選ぶ窓: 分類の新しい記録を、画像の切り抜きで並べる。選んだ記録は MIKAGE が切り抜いて記事の写真にする。
import { useEffect, useMemo, useState } from "react";
import { CheckIcon, ImageOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Picker } from "@/components/pick";
import { InlineField, Note, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import { LevelMark } from "../../app/LevelBand";
import { timeText } from "../../core/zone";
import { viewBlob } from "../../dash/views";
import { ask, call, type Link, type RecordRow } from "../api";
import { levelOf } from "../levels";
import { inTurn } from "../pictures";
import * as st from "../state";
import { targetsOf, valueOf } from "../targets";
import { addRecord, form } from "../writing";
import { recordsFor } from "./picking";

/** 切り抜く幅（m。0 は、記録の長さに合わせる）。 */
const SPANS: [number, string][] = [[0, "記録の長さに合わせる"], [100, "100 m"], [250, "250 m"], [500, "500 m"], [1000, "1 km"], [2000, "2 km"]];

export function RecordsDialog() {
  const add = recordsFor.value;
  return add ? <Inside add={add} onClose={() => { recordsFor.value = null; }} /> : null;
}

function Inside({ add, onClose }: { add: (ids: string[]) => void; onClose: () => void }) {
  const { choices, links } = useMemo(() => targetsOf(st.tree.value), [st.tree.value]);
  const own = form.value.links.filter((x) => !x.gone).map(valueOf);
  const [at, setAt] = useState(own[0] ?? "");
  const [span, setSpan] = useState(0);
  const [picked, setPicked] = useState<RecordRow[]>([]);
  const [got, setGot] = useState<{ at: string; records: RecordRow[]; cut: boolean; error: string } | null>(null);
  useEffect(() => {
    const link = links.get(at);
    if (!link) return;
    let on = true;
    call<{ records: RecordRow[]; cut: boolean }>(ask("records", target(link)))
      .then((v) => { if (on) setGot({ at, ...v, error: "" }); }, (e: Error) => { if (on) setGot({ at, records: [], cut: false, error: e.message }); });
    return () => { on = false; };
  }, [at, links]);
  // この記事の分類を先に
  const list = [...choices.filter((c) => own.includes(c.value)).map((c) => ({ ...c, group: "この記事の分類" })), ...choices.filter((c) => !own.includes(c.value))];
  const flip = (r: RecordRow) => setPicked((now) => (now.some((x) => x.id === r.id) ? now.filter((x) => x.id !== r.id) : [...now, r]));
  const done = () => { add(picked.map((r) => addRecord(r, span || r.span))); onClose(); };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[88vh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>観測記録から写真を選択</DialogTitle>
          <DialogDescription>記録の位置を中心に画像を切り抜き。撮像日時・衛星・場所・機密区分も記録</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <InlineField label="分類・個体"><Picker label="分類・個体" search className="w-72" choices={list} value={at ? [at] : []} none="選択" onChange={([v]) => setAt(v)} /></InlineField>
          <InlineField label="切り抜く幅"><NativeSelect size="sm" aria-label="切り抜く幅" value={String(span)} onChange={(e) => setSpan(Number(e.target.value))}>{SPANS.map(([v, name]) => <NativeSelectOption key={v} value={String(v)}>{name}</NativeSelectOption>)}</NativeSelect></InlineField>
          {got?.at === at && got.records.length ? <Note>新しい順に {got.records.length} 件{got.cut ? "まで表示" : ""}</Note> : null}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!at ? <Note className="p-6 text-center">分類か個体を選択</Note> : got?.at !== at ? <Spinner className="m-6" /> : got.error ? <Problem>{got.error}</Problem>
            : !got.records.length ? <Note className="p-6 text-center">画像のある観測記録なし</Note>
              : <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3 p-1">{got.records.map((r) => <RecordCard key={r.id} r={r} span={span || r.span} on={picked.some((x) => x.id === r.id)} onClick={() => flip(r)} />)}</div>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>キャンセル</Button>
          <Button disabled={!picked.length} onClick={done}>{picked.length ? `${picked.length} 枚を追加` : "追加"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const target = (x: Link): Record<string, string> => (x.kind === "MEMBER" ? { kind: x.of ?? "", member: x.id } : { kind: x.name });

function RecordCard({ r, span, on, onClick }: { r: RecordRow; span: number; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn("relative overflow-hidden rounded-md border text-left text-xs hover:border-primary", on && "border-primary ring-2 ring-primary")}>
      <Chip r={r} span={span} />
      {on ? <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground"><CheckIcon className="size-3.5" /></span> : null}
      <div className="flex flex-col gap-0.5 p-1.5">
        <span className="overflow-hidden font-semibold text-ellipsis whitespace-nowrap">{r.name || r.kind.split(" > ").at(-1)}</span>
        <span className="text-muted-foreground">{r.time === null ? "" : timeText(r.time)}</span>
        <span className="flex items-center gap-1 text-muted-foreground"><span className="overflow-hidden text-ellipsis whitespace-nowrap">{[r.satellite, r.confidence].filter(Boolean).join("・")}</span><LevelMark level={r.level ? levelOf(r) : null} /></span>
      </div>
    </button>
  );
}
/** 切り抜きの見本（写真になるものと同じ切り抜き方）。 */
function Chip({ r, span }: { r: RecordRow; span: number }) {
  const [now, setNow] = useState({ url: "", why: "" });
  useEffect(() => {
    let on = true;
    let url = "";
    setNow({ url: "", why: "" });
    const q = { image: r.image || r.imageName, name: r.imageName !== r.image ? r.imageName : null, lon: r.lon, lat: r.lat, span, size: 240, ...(r.file && r.px !== null && r.py !== null ? { file: r.file, px: r.px, py: r.py } : {}) };
    void inTurn(() => (on ? viewBlob("obs_flow", "chip", q) : Promise.reject(new Error("")))).then((b) => { if (on) { url = URL.createObjectURL(b); setNow({ url, why: "" }); } }, (e: Error) => { if (on) setNow({ url: "", why: e.message }); });
    return () => { on = false; if (url) URL.revokeObjectURL(url); };
  }, [r, span]);
  return (
    <div className="grid aspect-square w-full place-items-center overflow-hidden bg-muted">
      {now.url ? <img src={now.url} alt="" className="size-full object-cover" /> : now.why ? <span className="flex flex-col items-center gap-1 p-2 text-center text-muted-foreground"><ImageOffIcon className="size-5" />{now.why}</span> : <Spinner />}
    </div>
  );
}
