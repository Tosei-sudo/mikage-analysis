// 「パネルを追加」のいちばん上の「どう見せたい？」（dash/propose.ts）: 見たいものを言葉で書くと、MIKAGE の小さな生成 AI が部品を 1 つ選び、
// 中身（データ・項目・まとめ方・値・色分け）を仮に入れる。人が見て「追加」か「編集してから追加」。ほかの候補を押せばそちらに。
// 窓を開いたらすぐ、モデルの読み込みと部品の一覧の読み取りを頼んでおく（書いている間に済むように）。
import { type FormEvent, useEffect, useRef, useState } from "react";
import { signal } from "@preact/signals-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { status } from "../core/esri.js";
import { MAX_ASK, type ProposePart, type Settings, askParts, askSettings, asksSettings, prepare, settingRows } from "./propose";
import { type AskLists, addProposed, editable, opens, readAsk } from "./propose-add";

export const proposeOpen = signal(false);

const EXAMPLES = ["月ごとの観測記録の件数の推移", "チームごとの撮像依頼の件数を比べたい", "記録の集まっている場所を地図で", "衛星の障害の期間を帯で"];

/** 提案（picks: いちばん合うものから。shown: 今見ているもの。filled: 部品ごとの中身）。 */
interface Proposed {
  question: string;
  picks: ProposePart[];
  shown: string;
  filled: Record<string, Settings | string>;
}

export function ProposeDialog() {
  const open = proposeOpen.value;
  // 閉じたら中身ごと捨てる（次に開いたときは、そのときのデータから）
  return open ? <Body /> : null;
}

function Body() {
  const [q, setQ] = useState("");
  const [stage, setStage] = useState("");
  const [made, setMade] = useState<Proposed | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const lists = useRef<Promise<AskLists> | null>(null);
  // MIKAGE への頼みは 1 つずつ（前の答えを待ってから次を送る）
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const ac = useRef(new AbortController());
  const read = () => (lists.current ??= readAsk());
  useEffect(() => {
    const stop = (ac.current = new AbortController());
    void read().then(async (l) => { if (!stop.signal.aborted) await prepare(l.parts, l.data); }, () => {});
    return () => stop.abort();
  }, []);
  const next = <T,>(ask: () => Promise<T>): Promise<T> => {
    const p = line.current.then(ask, ask);
    line.current = p.catch(() => {});
    return p;
  };
  const close = () => { proposeOpen.value = false; };
  /** 部品の中身を聞く（聞いてあればそのまま）。 */
  const fill = async (p: Proposed, part: ProposePart, l: AskLists) => {
    if (part.name in p.filled) return;
    const put = (v: Settings | string) => setMade((m) => (m && m.question === p.question ? { ...m, filled: { ...m.filled, [part.name]: v } } : m));
    if (!asksSettings(part)) return put({});
    try {
      const v = await next(() => (ac.current.signal.aborted ? Promise.resolve({}) : askSettings(p.question, part, l.parts, l.data, ac.current.signal)));
      if (!ac.current.signal.aborted) put(v);
    } catch (e) {
      if (!ac.current.signal.aborted) put((e as Error).message);
    }
  };
  const propose = async (e?: FormEvent) => {
    e?.preventDefault();
    const question = q.trim();
    if (!question || stage) return;
    const { signal: stop } = ac.current;
    setError("");
    setMade(null);
    setStage("生成 AI が部品を選択中…（はじめはモデルの読み込みと一覧の読み取りで 1 分ほど）");
    try {
      const l = await read();
      const picks = await next(() => askParts(question, l.parts, l.data, stop));
      if (stop.aborted) return;
      if (!picks.length) {
        setError("合う部品なし（ミカゲのデータで作れる頼みではないとの答え）。言い方を変えて再実行か、「パネルを追加」の一覧から");
        return;
      }
      const p: Proposed = { question, picks, shown: picks[0].name, filled: {} };
      setMade(p);
      setStage("");
      await fill(p, picks[0], l);
    } catch (x) {
      if (!stop.aborted) setError((x as Error).message);
    } finally {
      if (!stop.aborted) setStage("");
    }
  };
  const look = async (part: ProposePart) => {
    if (!made) return;
    const p = { ...made, shown: part.name };
    setMade(p);
    await fill(p, part, await read());
  };
  const add = async (edit: boolean) => {
    if (!made || !shown) return;
    setAdding(true);
    try {
      const title = await addProposed(shown, typeof now === "object" ? now : {}, await read(), edit);
      close();
      if (title) status(`「${title}」を追加`);
    } catch (e) {
      setError((e as Error).message);
      setAdding(false);
    }
  };
  const shown = made?.picks.find((p) => p.name === made.shown);
  const now = shown ? made!.filled[shown.name] : undefined;
  const rows = shown && typeof now === "object" ? settingRows(shown, now) : [];
  const ready = typeof now === "object" && !adding;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>どう見せたい？</DialogTitle>
          <DialogDescription>見たいものを言葉で入力。MIKAGE の生成 AI が「パネルを追加」の部品から 1 つを選び、中身を仮に入れる</DialogDescription>
        </DialogHeader>
        <form id="proposeForm" className="flex gap-2" onSubmit={(e) => void propose(e)}>
          <Input id="proposeText" autoFocus value={q} maxLength={MAX_ASK} aria-label="見たいもの" placeholder="例: 種別ごとの観測記録の数を比べたい" disabled={Boolean(stage)} onChange={(e) => setQ(e.target.value)} />
          <Button id="proposeAsk" type="submit" variant={made ? "outline" : "default"} disabled={Boolean(stage) || !q.trim()}>提案</Button>
        </form>
        {!made && !stage ? (
          <div className="flex flex-wrap gap-1">
            {EXAMPLES.map((x) => <Button key={x} type="button" variant="outline" size="xs" onClick={() => setQ(x)}>{x}</Button>)}
          </div>
        ) : null}
        {stage ? <Note className="flex items-center gap-1.5"><Spinner className="size-3" />{stage}</Note> : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        {made && shown ? (
          <>
            <section className="proposed flex flex-col gap-2 rounded-md border p-3" aria-label="提案の部品">
              <div>
                <div className="text-base font-semibold">{shown.name}</div>
                <div className="text-xs text-muted-foreground">{shown.hint ?? shown.about}</div>
              </div>
              {now === undefined ? <Note className="flex items-center gap-1.5"><Spinner className="size-3" />中身を選択中…</Note> : null}
              {typeof now === "string" ? <Notice tone="warn">中身の選択に失敗（{now}）{editable(shown) ? "。「編集してから追加」で手で選択" : ""}</Notice> : null}
              {rows.length ? (
                <dl className="proposedSettings grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
                  {rows.map(([k, v]) => [<dt key={`${k}t`} className="text-muted-foreground">{k}</dt>, <dd key={`${k}d`}>{v}</dd>])}
                </dl>
              ) : null}
              {shown.fits && !shown.id.startsWith("pick") ? <Note>期間や条件（「先月」「呉だけ」）は入れていない。追加のあと、期間の欄か「編集…」で指定</Note> : null}
            </section>
            {made.picks.length > 1 ? (
              <div className="proposedOthers flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">ほかの候補</span>
                {made.picks.filter((p) => p !== shown).map((p) => (
                  <Button key={p.id} type="button" variant="outline" size="xs" title={p.hint ?? p.about} disabled={adding} onClick={() => void look(p)}>{p.name}</Button>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={close}>{stage ? "取消" : "閉じる"}</Button>
          {shown && editable(shown) ? <Button id="proposeEdit" variant="outline" disabled={now === undefined || adding} onClick={() => void add(true)}>編集してから追加</Button> : null}
          {shown ? <Button id="proposePut" disabled={!ready} onClick={() => void add(false)}>{opens(shown) || "追加"}</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
