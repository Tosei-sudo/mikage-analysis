// ダッシュボードの窓: パネルの編集・ダッシュボードの設定・「ダッシュボードに追加」。
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import { autoLayer, DRAW_LABEL } from "../map/spec";
import * as sql from "../ui/sql/state";
import type { NoteChart } from "../notes/note";
import { DEFAULT_SIZE, HEIGHT_MODES, KIND_LABEL, PANEL_KINDS, REFRESH_MINUTES, isParamName, type HeightMode, type Panel, type PanelKind } from "./model";
import { SCRIPT_EXAMPLES, SCRIPT_MS } from "./script";
import * as st from "./state";

const CHART_KINDS: [NoteChart["kind"], string][] = [["bar", "棒"], ["line", "折れ線"], ["scatter", "散布図"], ["hist", "ヒストグラム"]];

function ColumnSelect({ value, columns, onChange, none, label }: { value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}

// ---- パネルの編集 ------------------------------------------------------------------------------------

export function PanelEditor() {
  const open = st.editorPanel.value;
  const [p, setP] = useState<Panel | null>(null);
  const [columns, setColumns] = useState<string[]>([]);
  const [trial, setTrial] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setP(open ? { ...open } : null);
    setTrial("");
    setColumns(open ? st.results.peek()[open.id]?.answer?.columns ?? [] : []);
  }, [open]);
  if (!open || !p) return null;
  const set = (patch: Partial<Panel>) => setP({ ...p, ...patch });
  const tryRun = async () => {
    setBusy(true);
    setTrial("");
    try {
      const a = await sql.query(p.lang, p.text, st.values.peek(), { force: true });
      setColumns(a.columns);
      setTrial(`${a.rows.length.toLocaleString("ja-JP")} 行・列 ${a.columns.join("、")}`);
    } catch (e) {
      setTrial((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const chart = p.chart ?? { kind: "bar" as const, x: "", ys: [], color: "" };
  const pickOk = !p.pick || (p.pick.column && isParamName(p.pick.param));
  const close = () => { st.editorPanel.value = null; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-2xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>パネルの編集</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題">
            <Input className="h-8" value={p.title} aria-label="題" onChange={(e) => set({ title: e.target.value })} />
          </FieldRow>
          <FieldRow label="種類">
            <NativeSelect size="sm" value={p.kind} aria-label="種類" onChange={(e) => {
              const kind = e.target.value as PanelKind;
              const [w, h] = DEFAULT_SIZE[kind];
              set({ kind, number: kind === "number" ? p.number ?? { value: "", reference: "", unit: "" } : p.number, ...(p.text || p.body ? {} : { w, h }) });
            }}>
              {PANEL_KINDS.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          {p.kind === "text" ? (
            <FieldRow label="本文" note="# 見出し・- 箇条書き・空行で段落">
              <Textarea rows={8} value={p.body} aria-label="本文" onChange={(e) => set({ body: e.target.value })} />
            </FieldRow>
          ) : (
            <>
              <FieldRow label="問い" note="共通の条件は SQL の :名前（ダッシュボードの上に入力欄）">
                <NativeSelect size="sm" value={p.lang} aria-label="問いの言語" onChange={(e) => set({ lang: e.target.value as "sql" | "sparql" })}>
                  <NativeSelectOption value="sql">SQL</NativeSelectOption>
                  <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
                </NativeSelect>
                <Button variant="outline" size="xs" disabled={!p.text.trim() || busy} onClick={() => void tryRun()}>試しに実行</Button>
                <Textarea rows={6} className="font-mono text-xs" value={p.text} aria-label="問い" spellCheck={false} onChange={(e) => set({ text: e.target.value })} />
                {trial ? <Note className="w-full">{trial}</Note> : null}
              </FieldRow>
              {p.kind === "number" ? (
                <>
                  <FieldRow label="値" note="1 行目のこの列の値（なしは行数）">
                    <ColumnSelect value={p.number?.value ?? ""} columns={columns} none="行数" label="値の列" onChange={(v) => set({ number: { ...p.number!, value: v } })} />
                  </FieldRow>
                  <FieldRow label="比べる値" note="1 行目のこの列の値との差を下に">
                    <ColumnSelect value={p.number?.reference ?? ""} columns={columns} none="なし" label="比べる値の列" onChange={(v) => set({ number: { ...p.number!, reference: v } })} />
                  </FieldRow>
                  <FieldRow label="単位">
                    <Input className="h-8 w-28" value={p.number?.unit ?? ""} aria-label="単位" onChange={(e) => set({ number: { ...p.number!, unit: e.target.value } })} />
                  </FieldRow>
                </>
              ) : null}
              {p.kind === "chart" ? (
                <FieldRow label="グラフ" note="横軸なしは結果に合わせて自動">
                  <NativeSelect size="sm" value={chart.kind} aria-label="グラフの形" onChange={(e) => set({ chart: { ...chart, kind: e.target.value as NoteChart["kind"] } })}>
                    {CHART_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                  </NativeSelect>
                  <ColumnSelect value={chart.x} columns={columns} none="横軸: 自動" label="横軸" onChange={(v) => set({ chart: v ? { ...chart, x: v } : null })} />
                  {chart.kind !== "hist" ? <ColumnSelect value={chart.ys[0] ?? ""} columns={columns} none="値: 件数" label="値" onChange={(v) => set({ chart: { ...chart, ys: v ? [v] : [] } })} /> : null}
                  {chart.kind === "line" || chart.kind === "scatter" ? <ColumnSelect value={chart.color} columns={columns} none="色分けなし" label="色分け" onChange={(v) => set({ chart: { ...chart, color: v } })} /> : null}
                </FieldRow>
              ) : null}
              {p.kind === "map" ? (
                <FieldRow label="レイヤー" note="細かな決め方は「SQL で開いて編集」から地図の画面で（「パネルに反映」で戻す）">
                  <span className="text-xs">{p.map.length ? p.map.map((m) => `${m.name}（${DRAW_LABEL[m.draw]}）`).join("、") : "結果に合わせて自動"}</span>
                  {p.map.length ? <Button variant="outline" size="xs" onClick={() => set({ map: [] })}>自動に戻す</Button> : null}
                  {columns.length && !p.map.length ? (
                    <Button variant="outline" size="xs" onClick={() => {
                      const r = st.results.peek()[p.id]?.answer;
                      const auto = r ? autoLayer(p.title || "結果", r.columns, r.rows) : null;
                      if (auto && typeof auto !== "string") set({ map: [auto] });
                    }}>今の結果で決める</Button>
                  ) : null}
                </FieldRow>
              ) : null}
              {p.kind !== "number" ? (
                <FieldRow label="押して絞り込み" note="押した行のこの列の値を、共通の条件 :名前 に入れる（ほかのパネルがその :名前 で絞る）">
                  <ColumnSelect value={p.pick?.column ?? ""} columns={columns} none="なし" label="押す列" onChange={(v) => set({ pick: v ? { column: v, param: p.pick?.param ?? "" } : null })} />
                  {p.pick ? (
                    <span className="inline-flex items-center gap-1 text-xs">→ :
                      <Input className="h-7 w-32 text-xs" value={p.pick.param} aria-label="入れる :名前" aria-invalid={!pickOk} onChange={(e) => set({ pick: { ...p.pick!, param: e.target.value.trim() } })} />
                    </span>
                  ) : null}
                </FieldRow>
              ) : null}
              <FieldRow label="式" note={<>JavaScript。transform(rows) で値の変更、style(x) で色・文字。道具: num(v, 桁)・date(v, "YYYY-MM-DD")・scale(v, 最小, 最大, [色…])・palette(i)。外への通信・このページへの操作は不可、{SCRIPT_MS / 1000} 秒で打ち切り</>}>
                <Button variant="outline" size="xs" onClick={() => set({ script: p.script.trim() ? p.script : SCRIPT_EXAMPLES[p.kind] ?? "" })} disabled={Boolean(p.script.trim())}>手本を入れる</Button>
                <Textarea rows={7} className="font-mono text-xs" value={p.script} aria-label="式" spellCheck={false} placeholder="// 式なし" onChange={(e) => set({ script: e.target.value })} />
              </FieldRow>
            </>
          )}
          {!pickOk ? <Notice tone="warn">:名前 は文字で始まり、文字・数字・_ のみ</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="panelApply" disabled={!pickOk} onClick={() => { st.putPanel(p); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- ダッシュボードの設定 --------------------------------------------------------------------------------

export function SettingsDialog() {
  const open = st.settingsOpen.value;
  const it = st.item.value;
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [height, setHeight] = useState<HeightMode>("fit");
  useEffect(() => {
    if (!open || !it) return;
    setTitle(it.title);
    setDescription(it.description);
    setShared(it.shared);
    setRefresh(st.layout.peek().refresh);
    setHeight(st.layout.peek().height);
  }, [open, it]);
  if (!open || !it) return null;
  const close = () => { st.settingsOpen.value = false; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>ダッシュボードの設定</DialogTitle>
          <DialogDescription>保存すると表（TBL_DASHBOARD）に反映。共通の条件の今の値が、開いたときの値に</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題"><Input className="h-8" value={title} aria-label="ダッシュボードの題" onChange={(e) => setTitle(e.target.value)} /></FieldRow>
          <FieldRow label="説明"><Textarea rows={3} value={description} aria-label="説明" onChange={(e) => setDescription(e.target.value)} /></FieldRow>
          <FieldRow label="見せる相手">
            <Check checked={shared} onChange={setShared}>全員の一覧に表示（外すと自分のみ。リンクを知っていれば開く）</Check>
          </FieldRow>
          <FieldRow label="自動更新">
            <NativeSelect size="sm" value={String(refresh)} aria-label="自動更新の既定" onChange={(e) => setRefresh(Number(e.target.value))}>
              {REFRESH_MINUTES.map((m) => <NativeSelectOption key={m} value={String(m)}>{m ? `${m} 分ごと` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="高さ" note={height === "fit" ? "段の高さを画面に合わせて伸び縮み（壁の画面・全画面向き）" : "段の高さは決まったまま、下へいくらでも伸ばせる（編集中は端へ運ぶと自動でスクロール）"}>
            <NativeSelect size="sm" value={height} aria-label="高さ" onChange={(e) => setHeight(e.target.value as HeightMode)}>
              {HEIGHT_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button onClick={() => {
            st.setItemProps({ title: title.trim() || it.title, description: description.trim(), shared });
            if (refresh !== st.layout.peek().refresh || height !== st.layout.peek().height) st.setLayoutProps({ refresh, height });
            close();
          }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- ダッシュボードに追加 ------------------------------------------------------------------------------

export function AddDialog() {
  const adding = st.adding.value;
  const [kind, setKind] = useState<PanelKind>("table");
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    if (!adding) return;
    setKind(adding.panel.kind);
    setTitle(adding.panel.title);
    if (!st.listing.peek()) void st.loadList();
    const it = st.item.peek();
    setTarget(it?.id && st.editing.peek() ? it.id : it?.id && it.mine ? it.id : "");
  }, [adding]);
  if (!adding) return null;
  const mine = (st.listing.value?.items ?? []).filter((x) => x.mine);
  const close = () => { st.adding.value = null; };
  const ok = () => {
    const base = adding.fromResult && kind !== adding.panel.kind ? st.panelFromResult(kind) ?? adding.panel : adding.panel;
    const [w, h] = DEFAULT_SIZE[kind];
    void st.addTo(target, { ...base, kind, title: title.trim(), w, h, number: kind === "number" ? base.number ?? { value: "", reference: "", unit: "" } : base.number });
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>ダッシュボードに追加</DialogTitle>
          <DialogDescription>問いと見せ方をパネルとして追加（結果の行は残さず、開くたびに読み直す）</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="追加先">
            <NativeSelect size="sm" value={target} aria-label="追加先" onChange={(e) => setTarget(e.target.value)}>
              <NativeSelectOption value="">新しいダッシュボード</NativeSelectOption>
              {mine.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.title}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="見せ方">
            <NativeSelect size="sm" value={kind} aria-label="見せ方" onChange={(e) => setKind(e.target.value as PanelKind)}>
              {PANEL_KINDS.filter(([k]) => k !== "text").map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="題"><Input className="h-8" value={title} aria-label="パネルの題" placeholder={KIND_LABEL[kind]} onChange={(e) => setTitle(e.target.value)} /></FieldRow>
          {st.listing.value?.readOnly ? <Notice tone="warn">追加は MIKAGE から開いたときのみ可能</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="dashAddOk" disabled={Boolean(st.listing.value?.readOnly)} onClick={ok}>追加</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
