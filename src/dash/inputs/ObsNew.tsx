// 入力「観測記録の作成」（2026-12-25 tsudo「Webダッシュボード側から、観測記録作れるといいな」）: 「画像を見る」の「クリック記録」で押した
// 点（recording.ts）から新しい記録を作り、前後の画像の対象物を継続・消失・不可で記録し、点検して完了する。この画像の記録は開いて直せる。
// 測る・確かめる・書くのは MIKAGE（mikage/input/obs_new/…。観測記録のドックと同じ決まり）。記録 ID はフォームを開くときに MIKAGE が
// 決めるので、答えが届かずに押し直しても 1 件。決めることが残っていれば（ok: false）、ここで聞いて送り直す。
// AI の結果（外部 AI・検出の転記先）は、前後の画像の対象物の行（一致・候補・該当なし）と「AI 新規」に混ぜる: obs-new-ai.ts・ObsNewAi.tsx。
// 不可範囲・連続と並べる記録・可動部・候補の種別・削除は QGIS の観測記録で。決まりは obs-new.ts。
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { status } from "../../core/esri";
import { limit, sentCap } from "../../core/limit";
import { store } from "../../core/util";
import { dayText, timeText } from "../../core/zone";
import { titleOf } from "../../obs/title";
import * as dr from "../drawn";
import { written } from "../input-api";
import type { ImageItem } from "../inputs";
import * as masters from "../masters";
import * as rec from "../recording";
import { viewCall } from "../views";
import { type InputProps, imageItems, useAct } from "./common";
import { AiBar, FoundList } from "./ObsNewAi";
import { type Answer, type Ask, AskBox, CheckBox, type Finished, WorkBar } from "./ObsNewCheck";
import { FormBar, FormFields } from "./ObsNewForm";
import { CarriedList, RecordList } from "./ObsNewLists";
import {
  type Ai, type AiRead, type AiResult, type AiSay, aiOf, boardWith, candidatesOf, formOfMatch, formOfNew, foundFor, nameOf, nextOf, queueOf, readScores, scoresText, withoutDone,
} from "./obs-new-ai";
import {
  type Around, type Candidate, type Checked, type Form, type KindInfo, type Measured, type Rec, type Seen, type WorkState, asSame, blank, boardOf, bodyOf, fitActivity, formOf,
  inOrder, isTyped, whyNot, withMeasured, withWritten,
} from "./obs-new";

type Tab = "form" | "carried" | "found" | "records";
/** まとめて書いた答え（継続・AI の結果の記録・誤検出）。 */
type Done = { ok: true; said: string; records?: Rec[] } | ({ ok: false } & { ask: Ask["what"]; text: string; work?: WorkState; names?: Ask["names"] });
type Saved = { ok: true; said: string; record: Rec; recordId: string } | ({ ok: false } & { ask: Ask["what"]; text: string; record?: Rec | null; work?: WorkState });

/** どの画像に: ほかのパネルで選んだ画像か、「画像を見る」で「クリック記録」を入れた画像（あとから決めたほう）。first: クリック記録を受け取るのはこのパネル。 */
function useWanted(p: InputProps["p"], targets: InputProps["targets"]): { first: boolean; target: ImageItem | null; want: ImageItem | null } {
  useEffect(() => rec.take(p.id), [p.id]);
  const first = rec.takers.value[0] === p.id;
  const target = targets[0] ? imageItems(p, targets.slice(0, 1))[0] : null;
  const scene = first ? rec.asked.value : null;
  const [want, setWant] = useState<ImageItem | null>(target);
  useEffect(() => { if (target) setWant(target); }, [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (scene) setWant({ id: scene.id, catalog: scene.catalog, time: scene.time, sensor: "" }); }, [scene]);
  return { first, target, want };
}

/** 種別ごとの活動・個体（MIKAGE から。届くまでは null）。 */
function useKindInfo(kind: string, call: InputProps["call"], setError: (e: string) => void): KindInfo | null {
  const [info, setInfo] = useState<KindInfo | null>(null);
  const infos = useRef(new Map<string, KindInfo>());
  useEffect(() => {
    if (!kind) { setInfo(null); return; }
    const had = infos.current.get(kind);
    if (had) { setInfo(had); return; }
    let live = true;
    call<KindInfo>("kind", { kind }).then((v) => {
      infos.current.set(kind, { ...v, kind });
      if (live) setInfo({ ...v, kind });
    }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [kind]); // eslint-disable-line react-hooks/exhaustive-deps
  return info?.kind === kind ? info : null;
}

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

  const { first, target, want } = useWanted(p, targets);
  // 対象物の言い方（分類名(名前)）は、分類体系の呼び方で
  const classNames = masters.classNames.value;
  useEffect(() => masters.needClassNames(), []);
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

  const known = useKindInfo(f.kind, call, act.setError);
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
    return <Note className="m-auto p-2 text-center">記録する画像なし（他のパネル（画像のカード・表・地図）か、上の欄で画像を選択。「画像を見る」の「クリック記録」でも開始可能）</Note>;
  }
  const off = wall || !got;
  const body = (g: Around): React.ReactNode => {
    if (tab === "form") {
      return (
        <FormFields id={`obsNewForm-${p.id}`} f={f} set={set} info={known} kinds={g.kinds} confidences={confidences} reasons={reasons} keeps={g.keeps} off={off || busy && Boolean(ask)}
          seen={seen} from={f.found ? ai?.byTag.get(f.found) ?? null : null} going={placed && going ? placed.points.length : 0} owner={p.id} first={first} save={() => save()}
          same={(c) => { setF((x) => asSame(x, c)); setSeen((x) => ({ ...x, candidates: [] })); }} />
      );
    }
    if (tab === "carried") {
      return (
        <CarriedList got={g} ai={ai} focus={focus} things={things} picked={picked} setPicked={setPicked} reasons={reasons} off={off || busy} carry={carry} open={(c) => open(c, "source")}
          letGo={(r) => pick(r.tag, "")} there={(r, thing) => recordFound([r.tag], { [r.tag]: thing })} />
      );
    }
    if (tab === "records") return <RecordList records={g.records} ai={ai} open={(r) => open(r, "edit")} off={off} chosen={f.edit?.id ?? ""} />;
    return ai ? <FoundList got={g} ai={ai} off={off || busy} focus={focus} record={recordFound} reject={rejectFound} open={openFound} pick={pick} /> : null;
  };
  const reread = (
    <Button size="icon-xs" variant="ghost" className="ml-auto" aria-label="最新を取得" title="この画像の記録・前後の画像の対象物・担当の最新を取得" disabled={loads.busy} onClick={() => load(true)}>
      {loads.busy ? <Spinner /> : <RefreshCwIcon />}
    </Button>
  );
  return (
    <div className="obsNewInput flex h-full flex-col gap-1.5 text-sm">
      <ImageLine image={image} got={got} target={target} reread={reread} />
      {waiting && want ? <WaitNotice now={got?.image.name ?? image.id} want={want.id} drop={() => clear()} /> : null}
      {got ? (
        <>
          <div className="flex items-start gap-1">
            <ViewTabs tab={tab} setTab={setTab} f={f} got={got} ai={ai} />
            {reread}
          </div>
          {swap ? <SwapNotice name={swap.name} go={swap.go} back={() => setSwap(null)} /> : null}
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
            {body(got)}
            {!wall ? <Note className="pt-1 text-[11px]">不可範囲・見本の連続記録・可動部・記録の削除は QGIS の観測記録で操作</Note> : null}
          </div>
          {tab === "form" ? (
            <FormBar id={`obsNewForm-${p.id}`} f={f} busy={busy} off={off || busy || Boolean(problem) || !recordId || Boolean(ask)} problem={problem} typed={typed}
              cancel={() => { clear(); setSaid(""); act.setError(""); measures.setError(""); }} openInQgis={openInQgis} />
          ) : null}
          <Note className="obsNewSaid empty:hidden" role="status">{said}</Note>
        </>
      ) : null}
      <Errors all={[act.error, measures.error, loads.error, finds.error && `AI の結果: ${finds.error}`]} />
      {got && work ? (
        <div className="flex flex-col gap-1.5 border-t pt-1.5">
          {check ? (
            <CheckBox check={check} why={why} setWhy={setWhy} busy={busy} finish={(keep) => finish(true, keep)} back={() => setCheck(null)}
              show={(x) => { if (x.lon !== null && x.lat !== null) rec.look({ lon: x.lon, lat: x.lat, length: null }); x.records.map(byId).find(Boolean)?.(); }} />
          ) : null}
          <WorkBar work={work} user={user} off={wall || busy} typed={typed} checking={Boolean(check)} own={got.records.some((r) => r.mine)} release={release}
            openInQgis={f.edit ? null : () => openInQgis()} finish={() => finish()} />
        </div>
      ) : null}
    </div>
  );
}

/** 見ている画像の名前（上の「対象の画像」のとおりなら、繰り返さない）。 */
function ImageLine({ image, got, target, reread }: { image: ImageItem; got: Around | null; target: ImageItem | null; reread: React.ReactNode }) {
  const v = got?.image;
  if (v && target?.id === image.id && !v.qgis && v.scenes <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="obsNewImage min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold" title={v?.id ?? image.id}>{v?.name ?? image.id}</span>
      {v ? <Note>{[v.time === null ? "" : timeText(v.time), v.satellite, v.scenes > 1 ? `結合画像 ${v.scenes} シーン` : ""].filter(Boolean).join("・")}</Note> : null}
      {v?.qgis ? <Badge variant="outline" className="h-4 px-1 text-[10px]">QGIS で開いている</Badge> : null}
      {v ? null : reread}
    </div>
  );
}

function ViewTabs({ tab, setTab, f, got, ai }: { tab: Tab; setTab: (t: Tab) => void; f: Form; got: Around; ai: Ai | null }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" value={tab} className="flex-wrap" aria-label="観測記録の作成の表示" onValueChange={(v) => { if (v) setTab(v as Tab); }}>
      <ToggleGroupItem value="form" className="px-2">{f.edit ? "記録を編集" : f.source ? "継続" : "新しい記録"}</ToggleGroupItem>
      <ToggleGroupItem value="carried" className="obsNewCarriedTab px-2">前後の画像の対象物 {got.carried.length + got.more}</ToggleGroupItem>
      {ai && (ai.fresh.length || tab === "found") ? <ToggleGroupItem value="found" className="obsNewFoundTab px-2 text-purple-700 dark:text-purple-300">AI 新規 {ai.fresh.length + ai.read.more}</ToggleGroupItem> : null}
      <ToggleGroupItem value="records" className="obsNewRecordsTab px-2">この画像の記録 {got.records.length}</ToggleGroupItem>
    </ToggleGroup>
  );
}

/** 選んだ画像に替わるのを、入力中の記録が止めている。 */
function WaitNotice({ now, want, drop }: { now: string; want: string; drop: () => void }) {
  return (
    <Notice tone="warn" quiet>
      {`入力中の記録があるため、画像は ${now} のまま（選択した画像: ${want}）。保存か取消で切り替え `}
      <Button size="xs" variant="outline" className="dropForm" onClick={drop}>入力を破棄して切り替え</Button>
    </Notice>
  );
}

function SwapNotice({ name, go, back }: { name: string; go: () => void; back: () => void }) {
  return (
    <Notice tone="warn" quiet>
      {`入力中の記録あり。「${name}」を開くと破棄 `}
      <Button size="xs" variant="outline" onClick={go}>破棄して開く</Button>
      <Button size="xs" variant="ghost" onClick={back}>入力に戻る</Button>
    </Notice>
  );
}

function Errors({ all }: { all: string[] }) {
  return all.filter(Boolean).map((x) => <Notice key={x} tone="bad">{x}</Notice>);
}
