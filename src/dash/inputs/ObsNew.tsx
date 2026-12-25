// 入力「観測記録の作成」（2026-12-25 tsudo「Webダッシュボード側から、観測記録作れるといいな」）: 「画像を見る」の「クリック記録」で押した
// 点（recording.ts）から新しい記録を作り、前後の画像の対象物を継続・消失・不可で記録し、点検して完了する。この画像の記録は開いて直せる。
// 測る・確かめる・書くのは MIKAGE（mikage/input/obs_new/…。観測記録のドックと同じ決まり）。記録 ID はフォームを開くときに MIKAGE が
// 決めるので、答えが届かずに押し直しても 1 件。決めることが残っていれば（ok: false）、ここで聞いて送り直す。
// 不可範囲・連続と並べる記録・可動部・AI の結果・候補の種別・削除は QGIS の観測記録で。決まりは obs-new.ts。
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCheckIcon, CrosshairIcon, EyeOffIcon, MapPinIcon, MonitorIcon, RefreshCwIcon, RulerIcon, Undo2Icon, XIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { status } from "../../core/esri.js";
import { limit, sentCap } from "../../core/limit";
import { mikage } from "../../core/mikage";
import { dayText, timeText } from "../../core/zone";
import { titleOf } from "../../obs/title";
import * as dr from "../drawn";
import { written } from "../input-api";
import type { ImageItem } from "../inputs";
import { STATE_LOOK } from "../obs";
import * as rec from "../recording";
import { type ViewQuery, loadViewState, viewBlob, viewCall, viewState } from "../views";
import { type Chip, FlowMark, useChips } from "../views/ObsFlow";
import { chipKey } from "../views/obs-flow";
import { type InputProps, imageItems, useAct } from "./common";
import {
  type Around, type Candidate, type Carried, type Checked, type Finding, type Form, type KindInfo, type Measured, type Rec, type Seen, type WorkRow, type WorkState,
  SEEN_WORD, asSame, blank, boardOf, bodyOf, chipsOf, easy, formOf, inOrder, isTyped, kindAt, levelsOf, spanOf, whyNot, withMeasured, withWritten, workText,
} from "./obs-new";

type Tab = "form" | "carried" | "records";
type Answer = { across?: "whole" | "split"; twice?: "over" | "second" };
interface Ask {
  what: "across" | "twice" | "open";
  text: string;
  record?: Rec | null;
  work?: WorkState;
}
type Saved = { ok: true; said: string; record: Rec; recordId: string } | ({ ok: false } & { ask: Ask["what"]; text: string; record?: Rec | null; work?: WorkState });

/** 1 段の分類をボタンで並べる数（これより多ければ選ぶ欄）。 */
const CHIPS = 12;
/** 前後の画像の対象物を一度に出す数（切り出しを頼みすぎないように）。 */
const PAGE = 30;
const CHIP_PX = 88;

const day = (ms: number): string => dayText(ms).slice(5);
/** 押したものと、選ぶ欄の並び。 */
function Choices({ label, options, value, set, disabled, className = "" }: {
  label: string; options: string[]; value: string; set: (v: string) => void; disabled?: boolean; className?: string;
}) {
  if (options.length > CHIPS) {
    return (
      <NativeSelect size="sm" className={`max-w-full ${className}`} value={value} aria-label={label} disabled={disabled} onChange={(e) => set(e.target.value)}>
        <NativeSelectOption value="">（{label}を選択）</NativeSelectOption>
        {options.map((o) => <NativeSelectOption key={o} value={o}>{o}</NativeSelectOption>)}
      </NativeSelect>
    );
  }
  return (
    <div role="group" aria-label={label} className={`flex flex-wrap gap-1 ${className}`}>
      {options.map((o) => (
        <Button key={o} type="button" size="xs" variant={o === value ? "default" : "outline"} aria-pressed={o === value} disabled={disabled} onClick={() => set(o)}>{o}</Button>
      ))}
    </div>
  );
}

export function ObsNewInput({ p, state, user, wall, targets, call }: InputProps) {
  const confidences = (state.confidences as string[] | undefined) ?? [];
  const reasons = (state.unseen as string[] | undefined) ?? [];
  // 読む（この画像の記録）・測る・書くは別々に待つ（あとから始めたものが、別のものの答えを捨てないように）
  const loads = useAct();
  const measures = useAct();
  const act = useAct();

  // ---- どの画像に: ほかのパネルで選んだ画像か、「画像を見る」で「クリック記録」を入れた画像（あとから決めたほう） ----
  useEffect(() => rec.take(p.id), [p.id]);
  const first = rec.takers.value[0] === p.id;
  const target = targets[0] ? imageItems(p, targets.slice(0, 1))[0] : null;
  const scene = first ? rec.asked.value : null;
  const [want, setWant] = useState<ImageItem | null>(target);
  useEffect(() => { if (target) setWant(target); }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scene) setWant({ id: scene.id, catalog: scene.catalog, time: scene.time, sensor: "" }); }, [scene]);
  const [image, setImage] = useState<ImageItem | null>(null);
  const [read, setRead] = useState<{ key: string; v: Around } | null>(null);
  const got = image && read?.key === image.id ? read.v : null;

  // ---- フォーム ----
  const [f, setF] = useState<Form>(() => blank({ kind: "", activity: "", confidence: "" }));
  const [info, setInfo] = useState<KindInfo | null>(null);
  const [recordId, setRecordId] = useState("");
  /** この ID で保存を頼んだ（答えが届かなくても、書けているかもしれない）。 */
  const tried = useRef(false);
  const [seen, setSeen] = useState<{ candidates: Candidate[]; area: string }>({ candidates: [], area: "" });
  const [ask, setAsk] = useState<Ask | null>(null);
  const answers = useRef<Answer>({});
  /** 聞いていることに答えたあとの続き（担当の一覧から戻ったとき）。 */
  const again = useRef<(() => void) | null>(null);
  const [said, setSaid] = useState("");
  const [tab, setTab] = useState<Tab>("form");
  const [check, setCheck] = useState<Checked | null>(null);
  const [why, setWhy] = useState("");
  const placed = first ? rec.placed.value : null;
  const going = Boolean(placed && !placed.done);
  const typed = isTyped(f) || going;
  const same = Boolean(want && image && (want.id === image.id || got?.image.ids.includes(want.id)));
  const waiting = Boolean(want && !same && typed);

  const set = (patch: Partial<Form>) => {
    setF((x) => ({ ...x, ...patch }));
    setAsk(null);
    answers.current = {};
  };
  /** 空のフォームに（種別・活動・確度は残す）。 */
  const clear = (last: Pick<Form, "kind" | "activity" | "confidence"> = f) => {
    setF(blank({ kind: last.kind, activity: last.activity, confidence: last.confidence }));
    setSeen({ candidates: [], area: "" });
    setAsk(null);
    answers.current = {};
    if (first) rec.placed.value = null;
    dr.setDrawn(p.id, null);
    dr.stopDraw(p.id);
    if (tried.current) {
      // 書けているかもしれない ID は使い回さない
      tried.current = false;
      setRecordId("");
    }
  };

  // 画像が替わる（入力中なら、保存か取消まで待つ）
  useEffect(() => {
    if (!want || same || typed) return;
    setImage(want);
    setSaid("");
    setCheck(null);
    for (const x of [act, loads, measures]) x.setError("");
    clear();
  }, [want, same, typed]); // eslint-disable-line react-hooks/exhaustive-deps

  // この画像の記録・前後の画像の対象物・担当（開いたとき・書いたあと）
  const [round, setRound] = useState(0);
  const wroteAt = written.value.at;
  const readOnce = useRef("");
  const load = (fresh: boolean) => {
    if (!image) return;
    const key = image.id;
    void loads.read(() => call<Around>("around", { image, ...(fresh ? {} : { again: false }) }), (v) => {
      setRead({ key, v });
      setRecordId((id) => id || v.recordId);
      if (v.confidence !== null) setF((x) => (x.confidence ? x : { ...x, confidence: v.confidence ?? "" }));
      // 開いていた記録がほかで変わっていれば、今の内容に（直していない間だけ）
      setF((x) => {
        const now = x.edit ? v.records.find((r) => r.id === x.edit?.id) : undefined;
        return now && now.updatedAt !== x.edit?.updatedAt && !isTyped(x) ? formOf(now, "edit") : x;
      });
    });
  };
  useEffect(() => {
    const fresh = readOnce.current !== image?.id;
    readOnce.current = image?.id ?? "";
    load(fresh);
  }, [image, wroteAt, round]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (image && !recordId && read) load(false); }, [recordId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 種別ごとの活動・個体
  const infos = useRef(new Map<string, KindInfo>());
  useEffect(() => {
    if (!f.kind) { setInfo(null); return; }
    const had = infos.current.get(f.kind);
    if (had) { setInfo(had); return; }
    let live = true;
    const kind = f.kind;
    call<KindInfo>("kind", { kind }).then((v) => {
      infos.current.set(kind, { ...v, kind });
      if (live) setInfo({ ...v, kind });
    }).catch((e: Error) => { if (live) act.setError(e.message); });
    return () => { live = false; };
  }, [f.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = info?.kind === f.kind ? info : null;

  // 点を置き終えた → 測る（「画像を見る」の点・地図のパネルの点）
  const measure = (points: rec.Place[]) => void measures.read(() => call<Measured>("measure", { image, points, kind: f.kind }), (m) => {
    setF((x) => withMeasured(x, m));
    setSeen({ candidates: m.candidates, area: m.area });
    setAsk(null);
    answers.current = {};
    setSaid("");
  });
  const taken = useRef<rec.Placed | null>(null);
  useEffect(() => {
    if (!placed?.done || !image || taken.current === placed || !(got?.image.ids ?? [image.id]).includes(placed.scene.id)) return;
    taken.current = placed;
    setTab("form");
    measure(placed.points);
  }, [placed, image, got]); // eslint-disable-line react-hooks/exhaustive-deps
  const drawn = dr.drawnOf(p.id);
  useEffect(() => {
    if (!drawn?.point || !image) return;
    if (first) rec.placed.value = null;
    measure([drawn.point]);
    dr.setDrawn(p.id, null);
  }, [drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => dr.forget(p.id), [p.id]);

  /** 記録・対象物をフォームに（入力中のものは、もう一度押したら捨てる）。 */
  const [swap, setSwap] = useState("");
  const open = (r: Rec, how: "source" | "edit", sure = false) => {
    if (typed && !sure && (f.edit ?? f.source)?.id !== r.id) {
      setSwap(r.id);
      setTab("form");
      return;
    }
    setSwap("");
    clear();
    setF(formOf(r, how));
    setTab("form");
    setSaid("");
  };
  const byId = (id: string): [Rec, "source" | "edit"] | null => {
    const r = got?.records.find((x) => x.id === id);
    if (r) return [r, "edit"];
    const c = got?.carried.find((x) => x.id === id);
    return c ? [c, "source"] : null;
  };
  // 画像の上の印を押した
  const press = first ? rec.pressed.value : null;
  const lastPress = useRef(press?.n ?? 0);
  useEffect(() => {
    if (!press || press.n === lastPress.current) return;
    lastPress.current = press.n;
    const hit = byId(press.id);
    if (hit) open(...hit);
  }, [press]); // eslint-disable-line react-hooks/exhaustive-deps

  // 「画像を見る」に、この画像の記録・前後の画像の対象物・入力中の形を
  useEffect(() => {
    if (!first) return;
    rec.board.value = got ? boardOf(got, f, day) : null;
  }, [first, got, f]);

  // ---- 書く ----
  const busy = act.busy || measures.busy;
  /** 画像の画素（「画像を見る」で置いた点のとき。分からなければ MIKAGE が場所から決める）。 */
  const pixelOf = async (at: rec.Place): Promise<{ image?: ImageItem; pixel?: unknown }> => {
    if (!placed?.done || (f.edit && !f.move)) return {};
    const s = placed.scene;
    const shown: ImageItem = { id: s.id, catalog: s.catalog, time: s.time, sensor: "" };
    try {
      const v = await viewCall<{ file: string; x: number | null; y: number | null; inside: boolean }>("image_view", "pixel", undefined, {
        handle: s.handle, lon: at[0].toFixed(8), lat: at[1].toFixed(8), cap: sentCap(limit.peek()),
      });
      return v.inside && v.x !== null && v.y !== null ? { image: shown, pixel: { file: v.file, x: v.x, y: v.y } } : { image: shown };
    } catch {
      return { image: shown };
    }
  };
  const problem = whyNot(f, known);
  const wrote = (records: Rec[]) => setRead((x) => (x && x.key === image?.id ? { ...x, v: withWritten(x.v, records) } : x));
  const save = (answer: Answer = {}) => {
    if (busy || wall || problem || !f.at || !recordId || !image) return;
    answers.current = { ...answers.current, ...answer };
    void act.run(async () => {
      const form = f;
      const extra = await pixelOf(form.at!);
      tried.current = true;
      const v = await call<Saved>("save", { image, ...extra, recordId, ...bodyOf(form), ...answers.current });
      if (!v.ok) {
        // 聞かれただけ（まだ何も書いていない）
        tried.current = false;
        setAsk({ what: v.ask, text: v.text, record: v.record, work: v.work });
        again.current = () => save();
        return;
      }
      tried.current = false;
      wrote([v.record]);
      setRecordId(v.recordId);
      clear(form.edit ? { kind: form.kind, activity: form.activity, confidence: form.confidence } : form);
      setSaid(v.said);
      status(`観測記録の作成: ${v.said}`);
      setRound((n) => n + 1);
    });
  };
  const carry = (things: string[], how: Seen, reason = "") => {
    if (busy || wall || !things.length || !image) return;
    void act.run(async () => {
      const v = await call<{ ok: boolean; said: string; records?: Rec[]; ask?: "open"; text?: string; work?: WorkState }>("carry", { image, things, seen: how, ...(reason ? { reason } : {}) });
      if (!v.ok) {
        setAsk({ what: "open", text: v.text ?? "", work: v.work });
        again.current = () => carry(things, how, reason);
        return;
      }
      wrote(v.records ?? []);
      setAsk(null);
      setPicked(new Set());
      setSaid(v.said);
      status(`観測記録の作成: ${v.said}`);
      setRound((n) => n + 1);
    });
  };
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const things = useMemo(() => inOrder(got?.carried ?? []), [got]);
  useEffect(() => {
    const now = new Set(things.map((c) => c.objectId));
    setPicked((x) => ([...x].every((id) => now.has(id)) ? x : new Set([...x].filter((id) => now.has(id)))));
  }, [things]);

  // ---- 担当 ----
  const work = got?.work;
  const setWork = (w: WorkState) => setRead((x) => (x ? { ...x, v: { ...x.v, work: w } } : x));
  const finish = (sure = false) => {
    if (busy || !image) return;
    void act.run(async () => {
      const v = await call<{ ok: boolean; said?: string; check?: Checked; work: WorkState }>("finish", { image, ...(sure ? { sure: true, why: why.trim() } : {}) });
      setWork(v.work);
      if (!v.ok) { setCheck(v.check ?? null); return; }
      setCheck(null);
      setWhy("");
      setSaid(v.said ?? "");
      status(`観測記録の作成: ${v.said ?? ""}`);
      setRound((n) => n + 1);
    });
  };
  /** 自分の担当を手放す（row: ほかの画像の担当。なければこの画像）。 */
  const release = () => void act.run(async () => {
    const v = await call<{ said: string; work: WorkState }>("release", { image });
    setWork(v.work);
    setSaid(v.said);
  });
  const openInQgis = (record = "") => void act.run(async () => {
    const v = await call<{ message: string }>("open", { image, ...(record ? { record } : {}) });
    setSaid(v.message);
  });

  if (!image) {
    return <Note className="m-auto p-2 text-center">記録する画像なし（ほかのパネル（画像のカード・表・地図）で画像を選ぶか、上で選ぶ。「画像を見る」の「クリック記録」でも）</Note>;
  }
  const off = wall || !got;
  /** 上の「対象の画像」のとおりなら、画像の名前を繰り返さない。 */
  const plain = Boolean(got && target?.id === image.id && !got.image.qgis && got.image.scenes <= 1);
  const reread = (
    <Button size="icon-xs" variant="ghost" className="ml-auto" aria-label="最新を取得" title="この画像の記録・前後の画像の対象物・担当を読み直す" disabled={loads.busy} onClick={() => load(true)}>
      {loads.busy ? <Spinner /> : <RefreshCwIcon />}
    </Button>
  );
  return (
    <div className="obsNewInput flex h-full flex-col gap-1.5 text-sm">
      {plain ? null : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="obsNewImage min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold" title={got?.image.id ?? image.id}>{got?.image.name ?? image.id}</span>
          {got ? <Note>{[got.image.time === null ? "" : timeText(got.image.time), got.image.satellite, got.image.scenes > 1 ? `結合画像 ${got.image.scenes} シーン` : ""].filter(Boolean).join("・")}</Note> : null}
          {got?.image.qgis ? <Badge variant="outline" className="h-4 px-1 text-[10px]">QGIS で開いている</Badge> : null}
          {got ? null : reread}
        </div>
      )}
      {waiting && want ? (
        <Notice tone="warn" quiet>
          {`入力中の記録があるため、画像は ${got?.image.name ?? image.id} のまま（選んだ画像: ${want.id}）。保存か取消で替わる `}
          <Button size="xs" variant="outline" className="dropForm" onClick={() => clear()}>入力を捨てて替える</Button>
        </Notice>
      ) : null}
      {got ? (
        <>
          <div className="flex items-start gap-1">
            <ToggleGroup type="single" variant="outline" size="sm" value={tab} className="flex-wrap" aria-label="観測記録の作成の表示" onValueChange={(v) => { if (v) setTab(v as Tab); }}>
              <ToggleGroupItem value="form" className="px-2">{f.edit ? "記録を直す" : f.source ? "継続" : "新しい記録"}</ToggleGroupItem>
              <ToggleGroupItem value="carried" className="obsNewCarriedTab px-2">前後の画像の対象物 {got.carried.length + got.more}</ToggleGroupItem>
              <ToggleGroupItem value="records" className="obsNewRecordsTab px-2">この画像の記録 {got.records.length}</ToggleGroupItem>
            </ToggleGroup>
            {reread}
          </div>
          {swap && byId(swap) ? (
            <Notice tone="warn" quiet>
              {`入力中の記録あり。「${titleOf(byId(swap)![0].kind, byId(swap)![0].name)}」を開くと捨てる `}
              <Button size="xs" variant="outline" onClick={() => open(...byId(swap)!, true)}>捨てて開く</Button>
              <Button size="xs" variant="ghost" onClick={() => setSwap("")}>入力に戻る</Button>
            </Notice>
          ) : null}
          {ask ? (
            <AskBox ask={ask} busy={busy} answer={(a) => save(a)} back={() => { setAsk(null); answers.current = {}; }}
              call={call} act={act} closed={(w) => { setWork(w); setAsk(null); again.current?.(); }} />
          ) : null}
          {/* 送るのは欄と一覧だけ。保存と「点検して完了」はいつも見える所に */}
          <div className="min-h-44 flex-1 overflow-y-auto">
            {tab === "form" ? (
              <FormFields id={`obsNewForm-${p.id}`} f={f} set={set} info={known} kinds={got.kinds} confidences={confidences} reasons={reasons} keeps={got.keeps} off={off || busy && Boolean(ask)}
                seen={seen} going={placed && going ? placed.points.length : 0} owner={p.id} first={first} save={() => save()} same={(c) => { setF((x) => asSame(x, c)); setSeen((x) => ({ ...x, candidates: [] })); }} />
            ) : null}
            {tab === "carried" ? (
              <CarriedList got={got} things={things} picked={picked} setPicked={setPicked} reasons={reasons} off={off || busy} carry={carry} open={(c) => open(c, "source")} />
            ) : null}
            {tab === "records" ? <RecordList records={got.records} open={(r) => open(r, "edit")} off={off} chosen={f.edit?.id ?? ""} /> : null}
            {!wall ? <Note className="pt-1 text-[11px]">不可範囲・見本の連続記録・可動部・AI の結果・記録の削除は QGIS の観測記録で</Note> : null}
          </div>
          {tab === "form" ? (
            <Bar>
              <Button type="submit" form={`obsNewForm-${p.id}`} size="sm" className="saveObsNew" disabled={off || busy || Boolean(problem) || !recordId || Boolean(ask)} title={problem}>
                {busy ? <Spinner /> : null}{f.edit ? "更新" : f.source && f.seen === "present" ? "継続として保存" : "保存"}
              </Button>
              <Button size="sm" variant="outline" className="cancelObsNew" disabled={!typed && !f.edit && !f.source} onClick={() => { clear(); setSaid(""); act.setError(""); measures.setError(""); }}>取消</Button>
              {f.edit ? <Button size="sm" variant="ghost" onClick={() => openInQgis(f.edit!.id)} title="QGIS の観測記録でこの記録を開く（削除・可動部など）"><MonitorIcon />QGIS で開く</Button> : null}
              {f.at && problem ? <Note className="obsNewProblem">{problem}</Note> : null}
            </Bar>
          ) : null}
          <Note className="obsNewSaid empty:hidden" role="status">{said}</Note>
        </>
      ) : null}
      {[act.error, measures.error, loads.error].filter(Boolean).map((x) => <Notice key={x} tone="bad">{x}</Notice>)}
      {got && work ? (
        <div className="flex flex-col gap-1.5 border-t pt-1.5">
          {check ? (
            <CheckBox check={check} why={why} setWhy={setWhy} busy={busy} finish={() => finish(true)} back={() => setCheck(null)}
              show={(x) => { const hit = x.records.map(byId).find(Boolean); if (x.lon !== null && x.lat !== null) rec.look({ lon: x.lon, lat: x.lat, length: null }); if (hit) open(...hit); }} />
          ) : null}
          <Bar>
            {work.on ? <Badge variant={work.mine ? "default" : "outline"} className="obsNewWork">{workText(work)}</Badge> : null}
            {work.open.length ? <Note title={work.open.map((x) => x.name).join("\n")}>ほかに担当中 {work.open.length} 件</Note> : null}
            <span className="ml-auto" />
            {work.on && work.mine && !got.records.some((r) => r.mine) ? <Button size="sm" variant="ghost" className="releaseObsNew" disabled={wall || busy} onClick={release}>手放す</Button> : null}
            {!f.edit ? <Button size="sm" variant="ghost" disabled={wall || busy} onClick={() => openInQgis()} title="この画像を QGIS の観測記録で開く"><MonitorIcon />QGIS で開く</Button> : null}
            {work.on ? (
              <Button size="sm" className="finishObsNew bg-green-700 text-white hover:bg-green-800" disabled={wall || busy || !work.mine || typed || Boolean(check)} onClick={() => finish()}
                title={typed ? "入力中の記録を保存か取消してから" : work.mine ? `担当 ${user} の記録を点検し、注意がなければ完了に` : "この画像は自分の担当でない（記録すると自分の担当に）"}>
                <CheckCheckIcon />点検して完了
              </Button>
            ) : null}
          </Bar>
        </div>
      ) : null}
    </div>
  );
}

// ---- フォーム ----------------------------------------------------------------------------------------

function FormFields({ id, f, set, info, kinds, confidences, reasons, keeps, off, seen, going, owner, first, save, same }: {
  id: string; f: Form; set: (patch: Partial<Form>) => void; info: KindInfo | null; kinds: string[]; confidences: string[]; reasons: string[]; keeps: Around["keeps"]; off: boolean;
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
            <Button type="button" size="xs" onClick={() => rec.settle()} title="置いた点だけで決める（Enter）">ここまで</Button>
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
        <Button type="button" size="xs" variant={asking ? "default" : "ghost"} disabled={off} onClick={() => dr.askDraw(owner, "point", "観測記録の場所")} title="ダッシュボードの地図のパネルをクリックして置く（画像を表示できないとき）">
          <MapPinIcon />地図で置く
        </Button>
        {f.at ? <Button type="button" size="icon-xs" variant="ghost" aria-label="画像で見る" title="画像で見る" onClick={() => rec.look({ lon: f.at![0], lat: f.at![1], length: Number(f.length) || null })}><CrosshairIcon /></Button> : null}
      </FieldRow>
      {seen.area ? <Notice tone="warn" quiet>不可範囲の中（{seen.area}）</Notice> : null}
      {seen.candidates.length && !f.source && !f.edit ? (
        <div className="obsNewSame rounded-md border border-warning/50 bg-warning/10 p-1.5">
          <div className="text-xs font-semibold">同一候補（選ぶと継続）</div>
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
        <FieldRow label="状態" labelWidth="4.5rem" note={f.seen === "gone" && !f.edit ? "活動は記録しない。備考は新しく書いたものだけ" : undefined}>
          <SeenChoice f={f} set={set} reasons={reasons} unseen={keeps.unseen} off={off} />
        </FieldRow>
      ) : null}
      <div className="rounded-md border-l-4 border-primary/70 bg-primary/5 px-2 py-1">
        <FieldRow label="分類（必須）" labelWidth="4.5rem">
          <div className="obsNewKind flex min-w-0 flex-col gap-1">
            {levels.map((l, i) => (
              <Choices key={i} label={`分類 ${i + 1} 段目`} options={l.options} value={l.chosen} disabled={off}
                set={(v) => { const kind = v ? kindAt(f.kind, i, v) : kindAt(f.kind, i, l.chosen); set({ kind, ...(kind === f.kind ? {} : { activity: "" }) }); }} />
            ))}
            {!kinds.length ? <Note>分類体系なし（管理者に連絡）</Note> : null}
          </div>
        </FieldRow>
        <FieldRow label={info?.nameLabel || "個体"} labelWidth="4.5rem">
          <Input className="h-7 min-w-0 flex-1 text-xs" list={list} value={f.object} placeholder="名前（分かるとき）" aria-label="個体の名前" disabled={off} onChange={(e) => set({ object: e.target.value })} />
          <datalist id={list}>{(info?.members ?? []).map((m) => <option key={m} value={m} />)}</datalist>
        </FieldRow>
      </div>
      {here ? (
        <div className="rounded-md border-l-4 border-orange-500/70 bg-orange-500/5 px-2 py-1">
          <FieldRow label="活動" labelWidth="4.5rem">
            {info?.activities.length ? <Choices label="活動" options={info.activities.includes(f.activity) || !f.activity ? info.activities : [...info.activities, f.activity]} value={f.activity} disabled={off}
              set={(v) => set({ activity: v === f.activity ? "" : v })} /> : <Note>{f.kind ? "この分類の活動なし" : "分類を選ぶと出る"}</Note>}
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
          <Button type="button" size="icon-xs" variant="ghost" aria-label="建物を外す" disabled={off} onClick={() => set({ building: null })}><XIcon /></Button>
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

// ---- 聞き返し ----------------------------------------------------------------------------------------

function AskBox({ ask, busy, answer, back, call, act, closed }: {
  ask: Ask; busy: boolean; answer: (a: Answer) => void; back: () => void; call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void;
}) {
  const button = (label: string, cls: string, go: () => void, main = false) => <Button size="xs" variant={main ? "default" : "outline"} className={cls} disabled={busy} onClick={go}>{label}</Button>;
  return (
    <div role="alertdialog" aria-label="保存の前の確認" className="obsNewAsk flex flex-col gap-1.5 rounded-md border border-warning/60 bg-warning/10 p-2">
      <div className="font-medium whitespace-pre-wrap">{ask.text}</div>
      {ask.what === "twice" && ask.record ? <Note>{[titleOf(ask.record.kind, ask.record.name), ask.record.activity, ask.record.confidence, ask.record.by].filter(Boolean).join("・")}</Note> : null}
      {ask.what === "open" && ask.work ? <OpenWork rows={ask.work.open} busy={busy} call={call} act={act} closed={closed} /> : null}
      <Bar>
        {ask.what === "across" ? <>{button("すべての記録を変更", "acrossWhole", () => answer({ across: "whole" }), true)}{button("別の対象物に分ける", "acrossSplit", () => answer({ across: "split" }))}</> : null}
        {ask.what === "twice" ? <>{button("今の記録を更新", "twiceOver", () => answer({ twice: "over" }), true)}{button("2 件目として記録", "twiceSecond", () => answer({ twice: "second" }))}</> : null}
        {button("入力に戻る", "askBack", back)}
      </Bar>
    </div>
  );
}

/** 自分のほかの画像の担当（点検して完了するか、手放す。すべて終えたら続きを保存する）。 */
function OpenWork({ rows, busy, call, act, closed }: { rows: WorkRow[]; busy: boolean; call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void }) {
  const [left, setLeft] = useState(rows);
  const [found, setFound] = useState<{ image: string; check: Checked } | null>(null);
  const [why, setWhy] = useState("");
  const done = (row: WorkRow, w: WorkState) => {
    const next = left.filter((x) => x.image !== row.image);
    setLeft(next);
    setFound(null);
    setWhy("");
    if (!next.length) closed({ ...w, mine: "", open: [] });
  };
  const finish = (row: WorkRow, sure = false) => void act.run(async () => {
    const v = await call<{ ok: boolean; check?: Checked; work: WorkState }>("finish", { image: { id: row.image }, ...(sure ? { sure: true, why: why.trim() } : {}) });
    if (v.ok) done(row, v.work);
    else if (v.check) setFound({ image: row.image, check: v.check });
  });
  const release = (row: WorkRow) => void act.run(async () => done(row, (await call<{ work: WorkState }>("release", { image: { id: row.image } })).work));
  return (
    <ul className="openWork flex flex-col gap-1">
      {left.map((x) => (
        <li key={x.image} data-image={x.image} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{x.name}{x.time === null ? "" : `（${timeText(x.time)}）`}・{x.status}</span>
            <Button size="xs" disabled={busy || found?.image === x.image} onClick={() => finish(x)}>点検して完了</Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => release(x)}>手放す</Button>
          </div>
          {found?.image === x.image ? <CheckBox check={found.check} why={why} setWhy={setWhy} busy={busy} finish={() => finish(x, true)} back={() => setFound(null)} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** 点検で見つかったこと。 */
function CheckBox({ check, why, setWhy, busy, finish, back, show }: {
  check: Checked; why: string; setWhy: (v: string) => void; busy: boolean; finish: () => void; back: () => void; show?: (x: Finding) => void;
}) {
  return (
    <div className="obsNewCheck flex flex-col gap-1 rounded-md border border-warning/60 bg-warning/10 p-2">
      <div className="font-medium">{check.summary}</div>
      <ul className="max-h-40 overflow-auto">
        {check.findings.map((x, i) => (
          <li key={i} className="flex items-start gap-1.5 py-0.5 text-xs">
            <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">{x.label}</Badge>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{x.text}</span>
            {show && (x.records.length || x.lon !== null) ? <Button size="xs" variant="ghost" className="h-5" onClick={() => show(x)}>見る</Button> : null}
          </li>
        ))}
        {check.skipped.map((x) => <li key={x} className="py-0.5 text-xs text-muted-foreground">点検せず: {x}</li>)}
      </ul>
      <Bar>
        <Input className="h-7 min-w-40 flex-1 text-xs" value={why} aria-label="このまま完了する理由" placeholder="このまま完了する理由（任意）" onChange={(e) => setWhy(e.target.value)} />
        <Button size="xs" className="finishAnyway" disabled={busy} onClick={finish}>このまま完了</Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={back}>戻って直す</Button>
      </Bar>
    </div>
  );
}

// ---- 前後の画像の対象物 --------------------------------------------------------------------------------

function UnseenMenu({ label, reasons, off, go, className = "" }: { label: string; reasons: string[]; off: boolean; go: (reason: string) => void; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="xs" variant="outline" className={className} disabled={off} title="見えない（雲・影など）"><EyeOffIcon />{label}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start">{reasons.map((r) => <DropdownMenuItem key={r} onSelect={() => go(r)}>{r}</DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  );
}

function CarriedList({ got, things, picked, setPicked, reasons, off, carry, open }: {
  got: Around; things: Carried[]; picked: Set<string>; setPicked: (x: Set<string>) => void; reasons: string[]; off: boolean;
  carry: (things: string[], how: Seen, reason?: string) => void; open: (c: Carried) => void;
}) {
  const [most, setMost] = useState(PAGE);
  const list = things.slice(0, most);
  // 絵は部品「対象物の流れ」の窓口から（MIKAGE が画像を読めなければ、なし）
  useEffect(() => { if (mikage.views) void loadViewState(); }, []);
  const canCut = mikage.views && Boolean(viewState.value?.parts.obs_flow?.chips);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wanted = useMemo(() => [...list].reverse().flatMap((c) => {
    const q = chipsOf(c, got.image, Math.round(CHIP_PX * dpr));
    return [{ key: chipKey(q.now), q: q.now }, { key: chipKey(q.then), q: q.then }];
  }), [list.map((c) => c.id).join("\n"), got.image.id, dpr]); // eslint-disable-line react-hooks/exhaustive-deps
  const blob = (path: string, q?: ViewQuery) => viewBlob("obs_flow", path, { ...q, cap: sentCap(limit.peek()) });
  const chips = useChips(blob, wanted, canCut, got.image.id);
  const quick = easy(things);
  const all = quick.length > 0 && quick.every((c) => picked.has(c.objectId));
  const ids = [...picked];
  if (!things.length) {
    return <Note className="obsNewNone p-2">前後の画像の対象物なし{got.gap ? `（画像の欠けに ${got.gap} 件）` : ""}</Note>;
  }
  return (
    <div className="obsNewCarried flex flex-col gap-1">
      <Bar>
        <Check checked={all} disabled={off || !quick.length} onChange={(v) => setPicked(v ? new Set(quick.map((c) => c.objectId)) : new Set())} title="不可範囲の中と分類なしのものは除く">すべて選ぶ</Check>
        <Button size="xs" className="carryPresent" disabled={off || !ids.length} onClick={() => carry(ids, "present")}>選択 {ids.length} 件を継続</Button>
        <Button size="xs" variant="outline" className="carryGone text-destructive" disabled={off || !ids.length} onClick={() => carry(ids, "gone")}>消失</Button>
        {got.keeps.unseen ? <UnseenMenu label="不可" className="carryUnseen" reasons={reasons} off={off || !ids.length} go={(r) => carry(ids, "unseen", r)} /> : null}
      </Bar>
      {got.gap ? <Note>画像の欠け（黒い所・範囲の外）にある {got.gap} 件は除く</Note> : null}
      {got.gapWhy ? <Note>画像の欠けは確認できず（{got.gapWhy}）: 欠けにある対象物も出る</Note> : null}
      <ul className="flex flex-col">
        {list.map((c) => {
          const q = chipsOf(c, got.image, Math.round(CHIP_PX * dpr));
          const title = titleOf(c.kind, c.name);
          return (
            <li key={c.objectId} data-thing={c.objectId} className="flex items-center gap-2 border-t py-1.5">
              <Check checked={picked.has(c.objectId)} disabled={off || c.unclassed} label={`${title} を選ぶ`} onChange={(v) => {
                const next = new Set(picked);
                if (v) next.add(c.objectId); else next.delete(c.objectId);
                setPicked(next);
              }} />
              {canCut ? (
                <>
                  <Cut chip={chips.get(chipKey(q.then))} c={c} word={`${c.side === "before" ? "前" : "後"}の画像 ${c.imageTime === null ? "" : day(c.imageTime)}`} here />
                  <Cut chip={chips.get(chipKey(q.now))} c={c} word="この画像" />
                </>
              ) : null}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <button type="button" className="cursor-pointer overflow-hidden text-left text-ellipsis whitespace-nowrap font-semibold hover:underline" title="画像で見る" onClick={() => rec.look(c)}>{title}</button>
                <Note className="overflow-hidden text-ellipsis whitespace-nowrap">
                  {[c.present ? c.activity : c.unseen ? `不可（${c.unseen}）` : "消失", c.confidence, c.imageTime === null ? c.imageName : `${c.side === "before" ? "前" : "後"} ${timeText(c.imageTime)}`, c.satellite].filter(Boolean).join("・")}
                </Note>
                <Bar className="gap-1">
                  <Button size="xs" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "present")}>継続</Button>
                  <Button size="xs" variant="outline" className="text-destructive" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "gone")}>消失</Button>
                  {got.keeps.unseen ? <UnseenMenu label="不可" reasons={reasons} off={off || c.unclassed} go={(r) => carry([c.objectId], "unseen", r)} /> : null}
                  <Button size="xs" variant="ghost" disabled={off} onClick={() => open(c)} title="活動・場所・大きさなどを直して継続">直して継続…</Button>
                  {c.area ? <Badge variant="outline" className="h-4 px-1 text-[10px]">不可範囲の中（{c.area}）</Badge> : null}
                  {c.unclassed ? <Badge variant="outline" className="h-4 px-1 text-[10px]">分類なし</Badge> : null}
                </Bar>
              </div>
            </li>
          );
        })}
      </ul>
      {things.length > most ? <Button size="xs" variant="outline" onClick={() => setMost((n) => n + PAGE)}>さらに {Math.min(PAGE, things.length - most)} 件（残り {things.length - most}）</Button> : null}
      {got.more ? <Note>ほか {got.more} 件は QGIS の観測記録で</Note> : null}
    </div>
  );
}

/** 切り出し 1 枚（前後の画像は記録の印、この画像は同じ場所の白抜きの印）。 */
function Cut({ chip, c, word, here = false }: { chip: Chip | undefined; c: Carried; word: string; here?: boolean }) {
  const span = spanOf(c);
  const mark = useMemo(() => {
    const per = CHIP_PX / span;
    const o = rec.outlineOf(c);
    const at = (q: rec.Place): [number, number] => [CHIP_PX / 2 + q[0] * per, CHIP_PX / 2 - q[1] * per];
    return { cx: CHIP_PX / 2, cy: CHIP_PX / 2, front: o ? at(o.front) : null, rear: o ? at(o.rear) : null, width: null };
  }, [c, span]);
  return (
    <figure className="obsNewCut m-0 shrink-0" title={chip?.why || word}>
      <div className="relative overflow-hidden rounded border bg-muted" style={{ width: CHIP_PX, height: CHIP_PX }}>
        {chip?.url ? <img src={chip.url} alt="" draggable={false} className="absolute inset-0 max-w-none" style={{ width: CHIP_PX, height: CHIP_PX }} />
          : <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-[10px] leading-tight text-muted-foreground">{chip?.why ? <span className="line-clamp-4">{chip.why}</span> : <Spinner />}</span>}
        {chip?.url ? <FlowMark m={mark} size={CHIP_PX} state={here ? (c.present ? "在" : c.unseen ? "不可" : "消失") : "在"} color={here ? (c.present ? "#fb2c56" : STATE_LOOK.消失.edge) : "#111827"} /> : null}
      </div>
      <figcaption className="text-center text-[10px] leading-4 text-muted-foreground">{word}</figcaption>
    </figure>
  );
}

// ---- この画像の記録 ------------------------------------------------------------------------------------

function RecordList({ records, open, off, chosen }: { records: Rec[]; open: (r: Rec) => void; off: boolean; chosen: string }) {
  if (!records.length) return <Note className="p-2">この画像の記録なし</Note>;
  return (
    <ul className="obsNewRecords flex flex-col">
      {records.map((r) => (
        <li key={r.id} data-record={r.id} className={`flex items-center gap-2 border-t py-1 ${r.id === chosen ? "bg-accent" : ""}`}>
          <button type="button" className="min-w-0 flex-1 cursor-pointer text-left hover:underline" title="画像で見る" onClick={() => rec.look(r)}>
            <span className="block overflow-hidden text-ellipsis whitespace-nowrap font-medium">{titleOf(r.kind, r.name)}</span>
            <span className="block overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">
              {[r.present ? r.activity : r.unseen ? `不可（${r.unseen}）` : "消失", r.confidence, r.length ? `${Math.round(r.length)} m` : "", r.by, r.review].filter(Boolean).join("・")}
            </span>
          </button>
          <Button size="xs" variant="outline" disabled={off} onClick={() => open(r)}>直す</Button>
        </li>
      ))}
    </ul>
  );
}
