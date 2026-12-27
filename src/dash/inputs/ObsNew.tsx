// 入力「観測記録の作成」（2026-12-25 tsudo「Webダッシュボード側から、観測記録作れるといいな」）: 「画像を見る」の「クリック記録」で押した
// 点（recording.ts）から新しい記録を作り、前後の画像の対象物を継続・消失・不可で記録し、点検して完了する。この画像の記録は開いて直せる。
// 測る・確かめる・書くのは MIKAGE（mikage/input/obs_new/…。観測記録のドックと同じ決まり）。記録 ID はフォームを開くときに MIKAGE が
// 決めるので、答えが届かずに押し直しても 1 件。決めることが残っていれば（ok: false）、ここで聞いて送り直す。
// AI の結果（外部 AI・検出の転記先）は、前後の画像の対象物の行（一致・候補・該当なし）と「AI 新規」に混ぜる: obs-new-ai.ts・ObsNewAi.tsx。
// 不可範囲・連続と並べる記録・可動部・候補の種別・削除は QGIS の観測記録で。決まりは obs-new.ts。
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
import { status } from "../../core/esri";
import { limit, sentCap } from "../../core/limit";
import { store } from "../../core/util";
import { dayText, timeText } from "../../core/zone";
import { titleOf } from "../../obs/title";
import * as dr from "../drawn";
import { written } from "../input-api";
import type { ImageItem } from "../inputs";
import { STATE_LOOK } from "../obs";
import * as masters from "../masters";
import * as rec from "../recording";
import { viewCall } from "../views";
import { type InputProps, imageItems, useAct } from "./common";
import { AiBar, ClassAsk, FoundList, OriginBadge, OriginMenu, SURE_INK } from "./ObsNewAi";
import { Choices } from "./ObsNewChoices";
import { Cut, cutPx, useCuts } from "./ObsNewCut";
import {
  type Ai, type AiRead, type AiResult, type AiSay, aiOf, boardWith, candidatesOf, formOfMatch, formOfNew, foundFor, nameOf, nextOf, originOf, placeOf, queueOf, readScores,
  scoreText, scoresText, withoutDone,
} from "./obs-new-ai";
import {
  type Around, type Candidate, type Carried, type Checked, type Finding, type Form, type KindInfo, type Measured, type Rec, type Seen, type WorkRow, type WorkState,
  SEEN_WORD, asSame, blank, boardOf, bodyOf, chipsOf, easy, fitActivity, formOf, inOrder, isTyped, kindAt, levelsOf, spanOf, whyNot, withMeasured, withWritten, workText,
} from "./obs-new";

type Tab = "form" | "carried" | "found" | "records";
type Answer = { across?: "whole" | "split"; twice?: "over" | "second" };
interface Ask {
  what: "across" | "twice" | "open" | "classes";
  text: string;
  record?: Rec | null;
  work?: WorkState;
  /** 分類体系にない AI のクラス名。 */
  names?: { name: string; count: number }[];
}
/** まとめて書いた答え（継続・AI の結果の記録・誤検出）。 */
type Done = { ok: true; said: string; records?: Rec[] } | ({ ok: false } & { ask: Ask["what"]; text: string; work?: WorkState; names?: Ask["names"] });
type Saved = { ok: true; said: string; record: Rec; recordId: string } | ({ ok: false } & { ask: Ask["what"]; text: string; record?: Rec | null; work?: WorkState });

/** 前後の画像の対象物を一度に出す数（切り出しを頼みすぎないように）。 */
const PAGE = 30;
/** 点検の答え（text: やり直したわけ）。 */
type Finished = { ok: boolean; said?: string; check?: Checked; text?: string; work: WorkState };
/** AI の確信度の下限・確認不要の確信度（表示の好みとして覚える）。 */
const AI_KEY = "mikage.analysis.obsAi";

const day = (ms: number): string => dayText(ms).slice(5);
export function ObsNewInput({ p, state, user, wall, targets, call }: InputProps) {
  const confidences = (state.confidences as string[] | undefined) ?? [];
  const reasons = (state.unseen as string[] | undefined) ?? [];
  // 読む（この画像の記録）・測る・書くは別々に待つ（あとから始めたものが、別のものの答えを捨てないように）
  const loads = useAct();
  const measures = useAct();
  const act = useAct();
  const finds = useAct();

  // ---- どの画像に: ほかのパネルで選んだ画像か、「画像を見る」で「クリック記録」を入れた画像（あとから決めたほう） ----
  useEffect(() => rec.take(p.id), [p.id]);
  // 対象物の言い方（分類名(名前)）は、分類体系の呼び方で
  const classNames = masters.classNames.value;
  useEffect(() => masters.needClassNames(), []);
  const first = rec.takers.value[0] === p.id;
  const target = targets[0] ? imageItems(p, targets.slice(0, 1))[0] : null;
  const scene = first ? rec.asked.value : null;
  const [want, setWant] = useState<ImageItem | null>(target);
  useEffect(() => { if (target) setWant(target); }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scene) setWant({ id: scene.id, catalog: scene.catalog, time: scene.time, sensor: "" }); }, [scene]);
  const [image, setImage] = useState<ImageItem | null>(null);
  const [read, setRead] = useState<{ key: string; v: Around } | null>(null);
  const got = image && read?.key === image.id ? read.v : null;

  // ---- AI の結果（この画像の記録・前後の画像の対象物との照合は MIKAGE） ----
  const [say, setSay] = useState<AiSay>(() => ({ ...readScores(store.get(AI_KEY)), picks: {}, kinds: {} }));
  const sayNow = useRef(say);
  const tell = (x: Partial<AiSay>) => {
    sayNow.current = { ...sayNow.current, ...x };
    setSay(sayNow.current);
  };
  const [aiRead, setAiRead] = useState<{ key: string; v: AiRead | null } | null>(null);
  const ai = useMemo(() => (image && aiRead?.key === image.id && aiRead.v ? aiOf(aiRead.v) : null), [image, aiRead]);
  /** 記録を読んだ回数（読んだあとに、結果を照らし直す）。 */
  const [looked, setLooked] = useState(0);
  const newest = useRef(false);
  /** 「次の要確認へ」で見ている結果の札。 */
  const [focus, setFocus] = useState("");
  const findAi = () => {
    if (!image || !looked) return;
    const key = image.id;
    const again = newest.current;
    newest.current = false;
    void finds.read(() => call<AiRead | { on: false }>("ai", { image, ai: sayNow.current, ...(again ? { again } : {}) }), (v) => setAiRead({ key, v: v.on ? v : null }));
  };
  useEffect(findAi, [looked, say]); // eslint-disable-line react-hooks/exhaustive-deps
  const doneAi = (gone: string[], records: Rec[] = []) => setAiRead((x) => (x?.v && x.key === image?.id ? { ...x, v: withoutDone(x.v, new Set(gone), records) } : x));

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

  /** 選び直した分類（活動が合うかは、その分類の活動が届いてから: fitActivity）。 */
  const newKind = useRef("");
  const set = (patch: Partial<Form>) => {
    if (patch.kind !== undefined) newKind.current = patch.kind;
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
    for (const x of [act, loads, measures, finds]) x.setError("");
    clear();
    tell({ picks: {} });
    setFocus("");
    setLooked(0);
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
      setLooked((n) => n + 1);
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
  useEffect(() => {
    if (!known || newKind.current !== known.kind) return;
    newKind.current = "";
    setF((x) => fitActivity(x, known));
  }, [known]);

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

  /** 記録・対象物・AI の結果をフォームに（入力中のものは、もう一度押したら捨てる）。 */
  const [swap, setSwap] = useState<{ name: string; go: () => void } | null>(null);
  const show = (id: string, name: string, make: () => Form, candidates: Candidate[] = [], sure = false) => {
    if (typed && !sure && (f.edit?.id ?? f.source?.id ?? f.found) !== id) {
      setSwap({ name, go: () => show(id, name, make, candidates, true) });
      setTab("form");
      return;
    }
    setSwap(null);
    clear();
    setF(make());
    setSeen({ candidates, area: "" });
    setTab("form");
    setSaid("");
  };
  const open = (r: Rec, how: "source" | "edit") => {
    // AI の結果と一致した対象物は、AI が見つけた位置・大きさで
    const hit = how === "source" && ai?.can ? ai.matched.get(r.objectId) : undefined;
    show(r.id, titleOf(r.kind, r.name), () => (hit ? formOfMatch(r, hit, got?.kinds ?? []) : formOf(r, how)));
  };
  const openFound = (r: AiResult) => show(r.tag, nameOf(r), () => formOfNew(r, got?.kinds ?? []), candidatesOf(r, got?.carried ?? []));
  const byId = (id: string): (() => void) | null => {
    const r = got?.records.find((x) => x.id === id);
    if (r) return () => open(r, "edit");
    const c = got?.carried.find((x) => x.id === id);
    if (c) return () => open(c, "source");
    const found = ai?.can ? ai.byTag.get(id) : undefined;
    return found ? () => openFound(found) : null;
  };
  // 画像の上の印を押した
  const press = first ? rec.pressed.value : null;
  const lastPress = useRef(press?.n ?? 0);
  useEffect(() => {
    if (!press || press.n === lastPress.current) return;
    lastPress.current = press.n;
    byId(press.id)?.();
  }, [press]); // eslint-disable-line react-hooks/exhaustive-deps

  // 「画像を見る」に、この画像の記録・前後の画像の対象物・入力中の形を
  useEffect(() => {
    if (!first) return;
    rec.board.value = got ? boardWith(boardOf(got, f, day), got, ai) : null;
  }, [first, got, f, ai, classNames]);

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
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const wrote = (records: Rec[]) => setRead((x) => (x && x.key === image?.id ? { ...x, v: withWritten(x.v, records) } : x));
  const save = (answer: Answer = {}) => {
    if (busy || wall || problem || !f.at || !recordId || !image) return;
    answers.current = { ...answers.current, ...answer };
    void act.run(async () => {
      const form = f;
      const extra = await pixelOf(form.at!);
      tried.current = true;
      const v = await call<Saved>("save", { image, ...extra, recordId, ...bodyOf(form), ...(form.found ? { ai: sayNow.current } : {}), ...answers.current });
      if (!v.ok) {
        // 聞かれただけ（まだ何も書いていない）
        tried.current = false;
        setAsk({ what: v.ask, text: v.text, record: v.record, work: v.work });
        again.current = () => save();
        return;
      }
      tried.current = false;
      wrote([v.record]);
      doneAi(form.found ? [form.found] : [], [v.record]);
      setRecordId(v.recordId);
      clear(form.edit ? { kind: form.kind, activity: form.activity, confidence: form.confidence } : form);
      setSaid(v.said);
      status(`観測記録の作成: ${v.said}`);
      setRound((n) => n + 1);
      judged(form.found ? [form.found] : []);
    });
  };
  /** まとめて書く（聞かれたら、答えたあとに retry で送り直す）。tags: 片付く AI の結果。 */
  const send = (path: string, body: Record<string, unknown>, tags: string[], retry: () => void) => void act.run(async () => {
    const v = await call<Done>(path, { image, ...body, ...(tags.length ? { ai: sayNow.current } : {}) });
    if (!v.ok) {
      setAsk({ what: v.ask, text: v.text, work: v.work, names: v.names });
      again.current = retry;
      return;
    }
    wrote(v.records ?? []);
    doneAi(tags, v.records);
    setAsk(null);
    setPicked(new Set());
    setSaid(v.said);
    status(`観測記録の作成: ${v.said}`);
    setRound((n) => n + 1);
    judged(tags);
  });
  /** 対象物を継続・消失・不可に（found: 一致した AI の結果の位置で記録するもの）。 */
  const carry = (things: string[], how: Seen, reason = "", found = how === "present" ? foundFor(ai, things) : {}) => {
    if (busy || wall || !things.length || !image) return;
    const tags = Object.values(found);
    send("carry", { things, seen: how, ...(reason ? { reason } : {}), ...(tags.length ? { found } : {}) }, tags, () => carry(things, how, reason, found));
  };
  /** AI の結果を、新しい対象物（picks: 選んだ対象物の継続）として記録。 */
  const recordFound = (tags: string[], picks: Record<string, string> = {}) => {
    if (busy || wall || !tags.length || !image) return;
    if (Object.keys(picks).length) tell({ picks: { ...sayNow.current.picks, ...picks } });
    send("ai_record", { tags }, tags, () => recordFound(tags));
  };
  const rejectFound = (tags: string[]) => {
    if (busy || wall || !tags.length || !image) return;
    send("ai_reject", { tags }, tags, () => rejectFound(tags));
  };
  const pick = (tag: string, thing: string) => tell({ picks: { ...sayNow.current.picks, [tag]: thing } });
  // 要確認の結果を、確信度の低い順に見ていく（見ているものを記録・誤検出にしたら次へ）
  const queue = useMemo(() => (ai ? queueOf(ai, say.sure) : []), [ai, say.sure]);
  const look = (r: AiResult | null) => {
    setFocus(r?.tag ?? "");
    if (!r) return;
    setTab(r.state === "matched" ? "carried" : "found");
    rec.look(r);
  };
  const judged = (tags: string[]) => {
    if (!focus || !tags.includes(focus)) return;
    const gone = new Set(tags);
    const at = queue.findIndex((r) => r.tag === focus);
    const left = [...queue.slice(at + 1), ...queue.slice(0, Math.max(at, 0))].filter((r) => !gone.has(r.tag));
    look(left[0] ?? null);
  };
  const things = useMemo(() => inOrder(got?.carried ?? []), [got]);
  /** 「AI の一致を継続」にする対象物（不可範囲の外）。 */
  const inMatch = useMemo(() => things.filter((c) => !c.area && ai?.matched.has(c.objectId)).map((c) => c.objectId), [things, ai]);
  useEffect(() => {
    const now = new Set(things.map((c) => c.objectId));
    setPicked((x) => ([...x].every((id) => now.has(id)) ? x : new Set([...x].filter((id) => now.has(id)))));
  }, [things]);

  // ---- 担当 ----
  const work = got?.work;
  const setWork = (w: WorkState) => setRead((x) => (x ? { ...x, v: { ...x.v, work: w } } : x));
  const finish = (sure = false, keep: Record<string, string> = {}) => {
    if (busy || !image) return;
    void act.run(async () => {
      const v = await call<Finished>("finish", { image, ai: sayNow.current, ...(sure ? { sure: true, why: why.trim(), keep } : {}) });
      setWork(v.work);
      if (!v.ok) { setCheck(v.check ? { ...v.check, note: v.text } : null); return; }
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
              {ai && (ai.fresh.length || tab === "found") ? <ToggleGroupItem value="found" className="obsNewFoundTab px-2 text-purple-700 dark:text-purple-300">AI 新規 {ai.fresh.length + ai.read.more}</ToggleGroupItem> : null}
              <ToggleGroupItem value="records" className="obsNewRecordsTab px-2">この画像の記録 {got.records.length}</ToggleGroupItem>
            </ToggleGroup>
            {reread}
          </div>
          {swap ? (
            <Notice tone="warn" quiet>
              {`入力中の記録あり。「${swap.name}」を開くと捨てる `}
              <Button size="xs" variant="outline" onClick={swap.go}>捨てて開く</Button>
              <Button size="xs" variant="ghost" onClick={() => setSwap(null)}>入力に戻る</Button>
            </Notice>
          ) : null}
          {ai ? (
            <AiBar ai={ai} say={say} loading={finds.busy} off={off || busy} todo={ai.can ? queue.length : 0}
              setScores={(x) => { tell(x); store.set(AI_KEY, scoresText(sayNow.current)); }} next={() => look(nextOf(queue, focus))} again={() => { newest.current = true; load(true); }}
              matched={tab === "carried" && ai.can ? inMatch.length : 0} carry={() => carry(inMatch, "present")} />
          ) : finds.busy && !aiRead ? <Note>AI の結果を取得中</Note> : null}
          {ask ? (
            <AskBox ask={ask} busy={busy} answer={(a) => save(a)} back={() => { setAsk(null); answers.current = {}; }} kinds={got.kinds} ai={say}
              classes={(kinds) => { tell({ kinds: { ...sayNow.current.kinds, ...kinds } }); setAsk(null); again.current?.(); }}
              call={call} act={act} closed={(w) => { setWork(w); setAsk(null); again.current?.(); }} />
          ) : null}
          {/* 送るのは欄と一覧だけ。保存と「点検して完了」はいつも見える所に */}
          <div className="min-h-44 flex-1 overflow-y-auto">
            {tab === "form" ? (
              <FormFields id={`obsNewForm-${p.id}`} f={f} set={set} info={known} kinds={got.kinds} confidences={confidences} reasons={reasons} keeps={got.keeps} off={off || busy && Boolean(ask)}
                seen={seen} from={f.found ? ai?.byTag.get(f.found) ?? null : null} going={placed && going ? placed.points.length : 0} owner={p.id} first={first} save={() => save()} same={(c) => { setF((x) => asSame(x, c)); setSeen((x) => ({ ...x, candidates: [] })); }} />
            ) : null}
            {tab === "carried" ? (
              <CarriedList got={got} ai={ai} focus={focus} things={things} picked={picked} setPicked={setPicked} reasons={reasons} off={off || busy} carry={carry} open={(c) => open(c, "source")}
                letGo={(r) => pick(r.tag, "")} there={(r, thing) => recordFound([r.tag], { [r.tag]: thing })} />
            ) : null}
            {tab === "found" && ai ? <FoundList got={got} ai={ai} off={off || busy} focus={focus} record={recordFound} reject={rejectFound} open={openFound} pick={pick} /> : null}
            {tab === "records" ? <RecordList records={got.records} ai={ai} open={(r) => open(r, "edit")} off={off} chosen={f.edit?.id ?? ""} /> : null}
            {!wall ? <Note className="pt-1 text-[11px]">不可範囲・見本の連続記録・可動部・記録の削除は QGIS の観測記録で</Note> : null}
          </div>
          {tab === "form" ? (
            <Bar>
              <Button type="submit" form={`obsNewForm-${p.id}`} size="sm" className="saveObsNew" disabled={off || busy || Boolean(problem) || !recordId || Boolean(ask)} title={problem}>
                {busy ? <Spinner /> : null}{f.edit ? "更新" : f.source && f.seen === "present" ? "継続として保存" : "保存"}
              </Button>
              <Button size="sm" variant="outline" className="cancelObsNew" disabled={!typed && !f.edit && !f.source && !f.found} onClick={() => { clear(); setSaid(""); act.setError(""); measures.setError(""); }}>取消</Button>
              {f.edit ? <Button size="sm" variant="ghost" onClick={() => openInQgis(f.edit!.id)} title="QGIS の観測記録でこの記録を開く（削除・可動部など）"><MonitorIcon />QGIS で開く</Button> : null}
              {f.at && problem ? <Note className="obsNewProblem">{problem}</Note> : null}
            </Bar>
          ) : null}
          <Note className="obsNewSaid empty:hidden" role="status">{said}</Note>
        </>
      ) : null}
      {[act.error, measures.error, loads.error, finds.error && `AI の結果: ${finds.error}`].filter(Boolean).map((x) => <Notice key={x} tone="bad">{x}</Notice>)}
      {got && work ? (
        <div className="flex flex-col gap-1.5 border-t pt-1.5">
          {check ? (
            <CheckBox check={check} why={why} setWhy={setWhy} busy={busy} finish={(keep) => finish(true, keep)} back={() => setCheck(null)}
              show={(x) => { if (x.lon !== null && x.lat !== null) rec.look({ lon: x.lon, lat: x.lat, length: null }); x.records.map(byId).find(Boolean)?.(); }} />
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

function FormFields({ id, f, set, info, kinds, confidences, reasons, keeps, off, seen, from, going, owner, first, save, same }: {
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
      {from ? (
        <Note className="obsNewFrom rounded-md border border-purple-600/30 bg-purple-600/5 px-1.5 py-0.5 [overflow-wrap:anywhere]">
          {`AI の結果から: ${from.origin}`}{from.problem && !f.kind ? `。AI のクラス「${from.called || from.cls}」は分類体系になし（分類を選択）` : ""}
        </Note>
      ) : null}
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
                set={(v) => { const kind = v ? kindAt(f.kind, i, v) : kindAt(f.kind, i, l.chosen); set({ kind }); }} />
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

function AskBox({ ask, busy, answer, back, kinds, ai, classes, call, act, closed }: {
  ask: Ask; busy: boolean; answer: (a: Answer) => void; back: () => void; kinds: string[]; ai: AiSay; classes: (kinds: Record<string, string>) => void;
  call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void;
}) {
  const button = (label: string, cls: string, go: () => void, main = false) => <Button size="xs" variant={main ? "default" : "outline"} className={cls} disabled={busy} onClick={go}>{label}</Button>;
  return (
    <div role="alertdialog" aria-label="保存の前の確認" className="obsNewAsk flex flex-col gap-1.5 rounded-md border border-warning/60 bg-warning/10 p-2">
      <div className="font-medium whitespace-pre-wrap">{ask.text}</div>
      {ask.what === "twice" && ask.record ? <Note>{[titleOf(ask.record.kind, ask.record.name), ask.record.activity, ask.record.confidence, ask.record.by].filter(Boolean).join("・")}</Note> : null}
      {ask.what === "open" && ask.work ? <OpenWork rows={ask.work.open} busy={busy} ai={ai} call={call} act={act} closed={closed} /> : null}
      {ask.what === "classes" ? <ClassAsk names={ask.names ?? []} kinds={kinds} busy={busy} go={classes} back={back} /> : null}
      {ask.what === "classes" ? null : <Bar>
        {ask.what === "across" ? <>{button("すべての記録を変更", "acrossWhole", () => answer({ across: "whole" }), true)}{button("別の対象物に分ける", "acrossSplit", () => answer({ across: "split" }))}</> : null}
        {ask.what === "twice" ? <>{button("今の記録を更新", "twiceOver", () => answer({ twice: "over" }), true)}{button("2 件目として記録", "twiceSecond", () => answer({ twice: "second" }))}</> : null}
        {button("入力に戻る", "askBack", back)}
      </Bar>}
    </div>
  );
}

/** 自分のほかの画像の担当（点検して完了するか、手放す。すべて終えたら続きを保存する）。 */
function OpenWork({ rows, busy, ai, call, act, closed }: { rows: WorkRow[]; busy: boolean; ai: AiSay; call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void }) {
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
  const finish = (row: WorkRow, sure = false, keep: Record<string, string> = {}) => void act.run(async () => {
    const v = await call<Finished>("finish", { image: { id: row.image }, ai, ...(sure ? { sure: true, why: why.trim(), keep } : {}) });
    if (v.ok) done(row, v.work);
    else if (v.check) setFound({ image: row.image, check: { ...v.check, note: v.text } });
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
          {found?.image === x.image ? <CheckBox check={found.check} why={why} setWhy={setWhy} busy={busy} finish={(keep) => finish(x, true, keep)} back={() => setFound(null)} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** 点検で見つかったことと、AI の一致で継続にするもの（確信度の低い順。違うものは外す）。 */
function CheckBox({ check, why, setWhy, busy, finish, back, show }: {
  check: Checked; why: string; setWhy: (v: string) => void; busy: boolean; finish: (keep: Record<string, string>) => void; back: () => void; show?: (x: Finding) => void;
}) {
  const matches = check.matches ?? [];
  const [out, setOut] = useState<Set<string>>(new Set());
  useEffect(() => setOut(new Set()), [check]);
  const kept = matches.filter((m) => !out.has(m.object));
  const warned = check.findings.length + check.skipped.length > 0;
  return (
    <div className="obsNewCheck flex flex-col gap-1 rounded-md border border-warning/60 bg-warning/10 p-2">
      {check.note ? <div className="obsNewCheckNote font-medium text-warning">{check.note}</div> : null}
      <div className="font-medium">{check.summary}</div>
      {matches.length ? (
        <div className="obsNewSettled rounded-md border border-green-700/50 bg-green-700/5 p-1.5">
          <Check checked={kept.length === matches.length} disabled={busy} onChange={(v) => setOut(v ? new Set() : new Set(matches.map((m) => m.object)))}>
            <b>AI の一致で継続にする {kept.length} 件</b>
          </Check>
          <Note>確信度の低い順。違うものは外す（外した対象物は未処理のまま）。活動・備考は付かない</Note>
          <ul className="max-h-40 overflow-auto">
            {matches.map((m) => (
              <li key={m.object} data-thing={m.object} className="flex items-center gap-1.5 py-0.5 text-xs">
                <Check checked={!out.has(m.object)} disabled={busy} label={`${titleOf(m.kind, m.name)} を継続にする`} onChange={(v) => { const next = new Set(out); if (v) next.delete(m.object); else next.add(m.object); setOut(next); }} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{m.text}</span>
                <Button size="xs" variant="ghost" className="h-5" onClick={() => rec.look({ lon: m.lon, lat: m.lat, length: null })}>画像で見る</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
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
        {warned || out.size ? <Input className="h-7 min-w-40 flex-1 text-xs" value={why} aria-label="このまま完了する理由" placeholder="このまま完了する理由（任意）" onChange={(e) => setWhy(e.target.value)} /> : null}
        <Button size="xs" className="finishAnyway" disabled={busy} onClick={() => finish(Object.fromEntries(kept.map((m) => [m.object, m.tag])))}>{kept.length ? `${kept.length} 件を継続して完了` : "このまま完了"}</Button>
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

function CarriedList({ got, ai, focus, things, picked, setPicked, reasons, off, carry, open, letGo, there }: {
  got: Around; ai: Ai | null;
  /** 「次の要確認へ」で見ている結果の札。 */
  focus: string;
  things: Carried[]; picked: Set<string>; setPicked: (x: Set<string>) => void; reasons: string[]; off: boolean;
  carry: (things: string[], how: Seen, reason?: string, found?: Record<string, string>) => void; open: (c: Carried) => void;
  /** AI の一致を外す・候補の位置で継続。 */
  letGo: (r: AiResult) => void; there: (r: AiResult, thing: string) => void;
}) {
  const [most, setMost] = useState(PAGE);
  const looking = ai?.byTag.get(focus)?.object ?? "";
  const at = looking ? things.findIndex((c) => c.objectId === looking) : -1;
  useEffect(() => { if (at >= most) setMost(at + 1); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { row.current?.scrollIntoView({ block: "nearest" }); }, [looking, at < most]);
  const list = things.slice(0, most);
  /** この画像での場所（AI の結果と一致していれば、AI が見つけた所）。 */
  const placed = useMemo(() => new Map(things.map((c) => [c.objectId, placeOf(c, ai?.can ? ai.matched.get(c.objectId) : undefined)])), [things, ai]);
  // 絵は部品「対象物の流れ」の窓口から（MIKAGE が画像を読めなければ、なし）
  const cutsOf = (c: Carried) => chipsOf(c, got.image, cutPx(), placed.get(c.objectId));
  const cut = useCuts(list.flatMap((c) => { const q = cutsOf(c); return [q.then, q.now]; }), got.image.id);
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
          const q = cutsOf(c);
          const title = titleOf(c.kind, c.name);
          const origin = originOf(ai, c.objectId);
          const hit = ai?.can ? ai.matched.get(c.objectId) : undefined;
          const here = placed.get(c.objectId)!;
          return (
            <li key={c.objectId} ref={c.objectId === looking ? row : undefined} data-thing={c.objectId} aria-current={(Boolean(looking) && c.objectId === looking) || undefined}
              className={`flex items-center gap-2 border-t py-1.5 ${c.objectId === looking ? "bg-purple-600/10" : origin?.look === "sure" ? "bg-green-700/10" : ""}`}>
              <Check checked={picked.has(c.objectId)} disabled={off || c.unclassed} label={`${title} を選ぶ`} onChange={(v) => {
                const next = new Set(picked);
                if (v) next.add(c.objectId); else next.delete(c.objectId);
                setPicked(next);
              }} />
              {cut ? (
                <>
                  <Cut chip={cut(q.then)} at={c} span={spanOf(c)} word={`${c.side === "before" ? "前" : "後"}の画像 ${c.imageTime === null ? "" : day(c.imageTime)}`}
                    state={c.present ? "在" : c.unseen ? "不可" : "消失"} color={c.present ? "#fb2c56" : STATE_LOOK.消失.edge} />
                  <Cut chip={cut(q.now)} at={here} span={spanOf(c)} word="この画像" color={hit ? SURE_INK : "#111827"} ring={hit?.ring} />
                </>
              ) : null}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button type="button" className="min-w-0 cursor-pointer overflow-hidden text-left text-ellipsis whitespace-nowrap font-semibold hover:underline" title="画像で見る" onClick={() => rec.look(here)}>{title}</button>
                  <OriginBadge o={origin} />
                </div>
                <Note className="overflow-hidden text-ellipsis whitespace-nowrap">
                  {[c.present ? c.activity : c.unseen ? `不可（${c.unseen}）` : "消失", c.confidence, c.imageTime === null ? c.imageName : `${c.side === "before" ? "前" : "後"} ${timeText(c.imageTime)}`, c.satellite].filter(Boolean).join("・")}
                </Note>
                <Bar className="gap-1">
                  <Button size="xs" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "present")} title={hit ? "AI が見つけた位置・大きさで継続" : undefined}>継続</Button>
                  <Button size="xs" variant="outline" className="text-destructive" disabled={off || c.unclassed} onClick={() => carry([c.objectId], "gone")}>消失</Button>
                  {got.keeps.unseen ? <UnseenMenu label="不可" reasons={reasons} off={off || c.unclassed} go={(r) => carry([c.objectId], "unseen", r)} /> : null}
                  <Button size="xs" variant="ghost" disabled={off} onClick={() => open(c)} title="活動・場所・大きさなどを直して継続">直して継続…</Button>
                  {origin?.result && ai?.can ? (
                    <OriginMenu o={origin} off={off || c.unclassed} letGo={() => letGo(origin.result!)} asBefore={() => carry([c.objectId], "present", "", {})} there={() => there(origin.result!, c.objectId)} />
                  ) : null}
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

// ---- この画像の記録 ------------------------------------------------------------------------------------

function RecordList({ records, ai, open, off, chosen }: { records: Rec[]; ai: Ai | null; open: (r: Rec) => void; off: boolean; chosen: string }) {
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
          {ai?.here.has(r.id) ? <Badge variant="outline" className="h-4 px-1 text-[10px]" title={`同じ場所に AI の結果あり\n${ai.here.get(r.id)!.origin}`}>AI 一致 {scoreText(ai.here.get(r.id)!.score)}</Badge> : null}
          <Button size="xs" variant="outline" disabled={off} onClick={() => open(r)}>直す</Button>
        </li>
      ))}
    </ul>
  );
}
