// ダッシュボードの窓: ダッシュボードの設定・データ・「ダッシュボードに追加」（パネルの編集は PanelEditor.tsx）。
import { useEffect, useState } from "react";
import { Link2Icon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import { CALC_KINDS, CALC_UNITS, MAX_CALC, type CalcColumn, type CalcKind, type CalcUnit, calcName } from "./calc";
import { ColumnSelect } from "./ColumnSelect";
import { type ColumnKind, kindsOf } from "./data";
import { dateMinus, fixDateMinus } from "../sql/dates";
import { DateMinusNotice } from "../ui/sql/parts";
import * as sql from "../ui/sql/state";
import {
  DASH_USES, DEFAULT_SIZE, HEIGHT_MODES, HIDDEN_KINDS, KIND_LABEL, THEMES, type Theme, PANEL_KINDS, REFRESH_MINUTES, defaultLink, MAX_DATA, type DashUse, type DataDef,
  type HeightMode, type PanelKind,
} from "./model";
import { freeName } from "./shared";
import { DataBadge } from "./SharedParts"; // 共通の指標
import { sharedDataLeft } from "./shared-state";
import { SkyDialog, SkySummary, skyOr } from "./SkyDialog";
import type { SkyStep } from "../icons/sky";
import { TIME_STEPS, SPEEDS, newTimebar, type TimebarSpec } from "./timebar";
import { PERIOD_STARTS } from "./period";
import { type DataLink, autoLinks, guessKey, guessLinkColumns, isDataName } from "./link";
import { SharedNow } from "./ShareDialog";
import { canSave } from "./sharing";
import * as st from "./state";
import type { Cap } from "../core/limit";
import { BoardCapRow, BoardLevelRow } from "./BoardLevel";
import { RELOAD_NOTE, ReloadSelect } from "./LayerFields";
import { usesTime } from "./clock-links";
import { AoiInsert } from "../ui/aoi/AoiField"; // IN_AOI を入れるボタン
import { FixButton, ReferenceButton } from "../ui/reference/ReferenceButton"; // SQL・SPARQL の書き方
import { sqlField } from "../ui/reference/open";
import { dataPlace } from "./hints"; // SQL の入力の候補

// ---- ダッシュボードの設定 --------------------------------------------------------------------------------

export function SettingsDialog() {
  const open = st.settingsOpen.value;
  const it = st.item.value;
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [shared, setShared] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [height, setHeight] = useState<HeightMode>("fit");
  const [theme, setTheme] = useState<Theme>("");
  const [splash, setSplash] = useState("");
  const [period, setPeriod] = useState("");
  const [timebar, setTimebar] = useState<TimebarSpec | null>(null);
  const [clockBar, setClockBar] = useState(false);
  const [use, setUse] = useState<DashUse>("");
  const [sky, setSky] = useState<SkyStep[] | undefined>();
  const [skyOpen, setSkyOpen] = useState(false);
  const [level, setLevel] = useState("");
  const [cap, setCap] = useState<Cap | undefined>();
  useEffect(() => {
    if (!open || !it) return;
    setSky(st.layout.peek().sky);
    setLevel(st.layout.peek().level ?? "");
    setCap(st.layout.peek().cap);
    setPeriod(st.layout.peek().period ?? "");
    setUse(st.layout.peek().use ?? "");
    setTimebar(st.layout.peek().timebar ?? null);
    setClockBar(Boolean(st.layout.peek().clockBar));
    setTitle(it.title);
    setDescription(it.description);
    setShared(it.shared);
    setRefresh(st.layout.peek().refresh);
    setHeight(st.layout.peek().height);
    setTheme(st.layout.peek().theme ?? "");
    setSplash(st.layout.peek().splash ?? "");
    // 開いたときだけ（窓から共有の相手を変えても、打っている途中の題などを残す）
  }, [open, it?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open || !it) return null;
  const close = () => { st.settingsOpen.value = false; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>ダッシュボードの設定</DialogTitle>
          <DialogDescription>保存すると表（TBL_DASHBOARD）に反映。共通の条件の現在の値を、開いたときの値として保存</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題"><Input className="h-8" value={title} aria-label="ダッシュボードの題" onChange={(e) => setTitle(e.target.value)} /></FieldRow>
          <FieldRow label="説明"><Textarea rows={3} value={description} aria-label="説明" onChange={(e) => setDescription(e.target.value)} /></FieldRow>
          <FieldRow label="公開の範囲">
            {it.id ? <SharedNow /> : <Check checked={shared} onChange={setShared}>全員の一覧に表示（チェックを外すと自分のみ。リンクがあれば閲覧可能）</Check>}
          </FieldRow>
          <BoardLevelRow value={level} onChange={setLevel} />
          <BoardCapRow value={cap} onChange={setCap} />
          <FieldRow label="自動更新">
            <NativeSelect size="sm" value={String(refresh)} aria-label="自動更新の既定" onChange={(e) => setRefresh(Number(e.target.value))}>
              {REFRESH_MINUTES.map((m) => <NativeSelectOption key={m} value={String(m)}>{m ? `${m} 分ごと` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="使い方" note={use === "wall" ? "大画面で全体の状況を確認。入力の部品は表示のみ（書き込みのボタンなし）" : "手元の画面で分析・作業を補助。入力の部品（MIKAGE から開いたとき）で書き込み可能"}>
            <NativeSelect size="sm" value={use} aria-label="使い方" onChange={(e) => setUse(e.target.value as DashUse)}>
              {DASH_USES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="高さ" note={height === "fit" ? "段の高さを画面に合わせて調整（壁の画面・全画面向き）" : "段の高さは固定し、下へ制限なく追加可能（編集中は端へ移動すると自動でスクロール）"}>
            <NativeSelect size="sm" value={height} aria-label="高さ" onChange={(e) => setHeight(e.target.value as HeightMode)}>
              {HEIGHT_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="明るさ" note="壁の画面・暗い部屋では「暗い」（このダッシュボードの表示中のみ）">
            <NativeSelect size="sm" value={theme} aria-label="明るさ" onChange={(e) => setTheme(e.target.value as Theme)}>
              {THEMES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="期間の切り替え" note="上の欄に「すべて・今日・7 日・30 日・90 日・今月・今年・期間を指定」を表示。データのパネルを、データごとの日時の列（「データ…」で変更可能）で絞り込み">
            <NativeSelect size="sm" value={period} aria-label="期間の切り替え" onChange={(e) => setPeriod(e.target.value)}>
              {PERIOD_STARTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="ページの時刻" note="現在に追従・選択した時刻・再生（早送り）。連動したパネル（雲量マップ・衛星パス・衛星の位置など。パネルごとに設定）に、この時刻を適用。表示しなくても連動は継続">
            <Check checked={clockBar} onChange={setClockBar}>上部に時刻の欄を表示</Check>
          </FieldRow>
          <FieldRow label="期間の再生" note="上部に時刻の帯と ▶ を表示。1 日（1 週・1 か月）ずつ期間を進めて、データのパネル（地図・グラフ・数値）に反映">
            <NativeSelect size="sm" value={timebar?.step ?? ""} aria-label="期間の再生" onChange={(e) => setTimebar(e.target.value ? { ...(timebar ?? newTimebar()), step: e.target.value as TimebarSpec["step"] } : null)}>
              <NativeSelectOption value="">表示しない</NativeSelectOption>
              {TIME_STEPS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            {timebar ? (
              <>
                <NativeSelect size="sm" value={String(timebar.ms)} aria-label="再生速度" onChange={(e) => setTimebar({ ...timebar, ms: Number(e.target.value) })}>
                  {SPEEDS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
                </NativeSelect>
                <Check checked={timebar.cumulative} onChange={(v) => setTimebar({ ...timebar, cumulative: v })}>先頭からの累計</Check>
              </>
            ) : null}
          </FieldRow>
          <FieldRow label="天気アイコン" note="SQL の CLOUD_ICON(雲量) が返す文字と絵。雲量は CLOUD_COVER(経度, 緯度, 日時) か CLOUD_COVER(形状, 日時)（日付のみの場合は日中の平均）">
            <SkySummary steps={skyOr(sky)} />
            <Button id="dashSky" variant="outline" size="xs" onClick={() => setSkyOpen(true)}>変更…</Button>
          </FieldRow>
          <FieldRow label="開いたときの案内" note="開くたびに最初に表示する文（見方・データの説明など。空欄なら表示しない）">
            <Textarea rows={3} value={splash} aria-label="開いたときの案内" onChange={(e) => setSplash(e.target.value)} />
          </FieldRow>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button onClick={() => {
            st.setItemProps({ title: title.trim() || it.title, description: description.trim(), ...(it.id ? {} : { shared }) });
            const l = st.layout.peek();
            if (refresh !== l.refresh || height !== l.height || theme !== (l.theme ?? "") || splash !== (l.splash ?? "") || period !== (l.period ?? "") || use !== (l.use ?? "") || level !== (l.level ?? "")) {
              st.setLayoutProps({ refresh, height, theme, splash, period: period || undefined, use: use || undefined, level: level || undefined });
            }
            if (JSON.stringify(timebar ?? null) !== JSON.stringify(st.layout.peek().timebar ?? null)) st.setAdvanced({ timebar: timebar ?? undefined });
            if (clockBar !== Boolean(st.layout.peek().clockBar)) st.setClockBar(clockBar);
            if (JSON.stringify(cap) !== JSON.stringify(st.layout.peek().cap)) st.setLayoutProps({ cap });
            if (JSON.stringify(sky) !== JSON.stringify(st.layout.peek().sky)) st.setSky(sky);
            close();
          }}>反映</Button>
        </DialogFooter>
        {skyOpen ? <SkyDialog value={skyOr(sky)} onApply={setSky} onClose={() => setSkyOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

// ---- データ ------------------------------------------------------------------------------------------

interface DraftData extends DataDef {
  /** 窓の中での印（開いたときの名前か「+番号」）。つなぐ列はこれで指す: 名前は打つ途中で空・ほかと同じになる。 */
  id: string;
  /** 開いたときの名前（名前を変えたら付け替える）。"" は新しいデータ。 */
  orig: string;
  /** 試しに実行した結果（列・行の数・列の種類）か誤り。 */
  trial?: { columns: string[]; rows: number; note: string; kinds: Record<string, ColumnKind> } | { error: string };
}

/** 計算列 1 行（名前・種類・元の列・単位）。cols は元の列、dates はそのうちの日時の列。 */
function CalcRow({ c, cols, dates, bad, onChange, onRemove }: {
  c: CalcColumn; cols: string[]; dates: string[]; bad: string; onChange: (c: CalcColumn) => void; onRemove: () => void;
}) {
  // 名前を変えていなければ、元の列・単位に合わせて名前も変える
  const put = (patch: Partial<CalcColumn>) => {
    const next = { ...c, ...patch };
    onChange(c.name === calcName(c) ? { ...next, name: calcName(next) } : next);
  };
  const pick = (value: string, label: string, onPick: (v: string) => void, list = dates) => (
    <NativeSelect size="sm" value={value} aria-label={label} aria-invalid={!value} onChange={(e) => onPick(e.target.value)}>
      <NativeSelectOption value="">{label}</NativeSelectOption>
      {(value && !list.includes(value) ? [value, ...list] : list).map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
    </NativeSelect>
  );
  return (
    <div className="calcRow flex flex-wrap items-center gap-1.5 text-xs">
      <Input className="h-7 w-52 text-xs" value={c.name} aria-label="計算列の名前" aria-invalid={Boolean(bad)} onChange={(e) => onChange({ ...c, name: e.target.value })} />
      <span>＝</span>
      <NativeSelect size="sm" value={c.kind} aria-label="計算の種類" onChange={(e) => put({ kind: e.target.value as CalcKind, to: "", by: "" })}>
        {CALC_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      {c.kind === "diff" ? (
        <>{pick(c.from, "開始日時", (v) => put({ from: v }))}<span>から</span>{pick(c.to, "終了日時", (v) => put({ to: v }))}<span>まで</span></>
      ) : (
        <>
          {pick(c.from, "日時の列", (v) => put({ from: v }))}
          <NativeSelect size="sm" value={c.by} aria-label="区分する列" onChange={(e) => put({ by: e.target.value })}>
            <NativeSelectOption value="">すべてを 1 つの並びとして計算</NativeSelectOption>
            {cols.filter((x) => !/^SHAPE$/i.test(x)).map((x) => <NativeSelectOption key={x} value={x}>{x}ごと</NativeSelectOption>)}
          </NativeSelect>
        </>
      )}
      <span>・単位</span>
      <NativeSelect size="sm" value={c.unit} aria-label="単位" onChange={(e) => put({ unit: e.target.value as CalcUnit })}>
        {CALC_UNITS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      </NativeSelect>
      <Button variant="ghost" size="icon-xs" aria-label="この計算列を削除" onClick={onRemove}><XIcon /></Button>
      {bad ? <span className="text-destructive">{bad}</span> : null}
    </div>
  );
}

let made = 0;
/** 窓で足したデータの印（データの名前にはならない形）。 */
const newId = () => `+${++made}`;

/** 自動でつなぐ組の説明（ボタンのポインターの説明）。 */
const AUTO_LINK_NOTE = "MIKAGE の表どうしを所定の列で結合: 観測記録 ID・撮像依頼 ID・画像 ID・イベント・建物・分類 ID（分類体系と結合）・個体・地域の管理番号、衛星カタログの衛星名と、他の表の衛星名（撮像依頼は衛星の並び、画像はセンサー）。まとまりごとに 1 本のみ（循環しない）。画像と撮像依頼は依頼の履歴の画像 ID で対応付け";

export function DataDialog() {
  const open = st.dataOpen.value;
  const [defs, setDefs] = useState<DraftData[]>([]);
  const [links, setLinks] = useState<DataLink[]>([]);
  const [busy, setBusy] = useState("");
  const [autoNote, setAutoNote] = useState("");
  useEffect(() => {
    if (!open) return;
    setDefs(st.layout.peek().data.map((d) => ({ ...d, id: d.name, orig: d.name })));
    setLinks(st.layout.peek().links.map((l) => ({ ...l })));
    setAutoNote("");
  }, [open]);
  if (!open) return null;
  const close = () => { st.dataOpen.value = false; };
  // 読んだ列（計算列は除く）と、その種類
  const colsOf = (d: DraftData) => {
    const own = new Set((d.calc ?? []).map((c) => c.name));
    return (d.trial && "columns" in d.trial ? d.trial.columns : st.dataColumns(d.orig || d.name)).filter((c) => !own.has(c));
  };
  const kindsFor = (d: DraftData): Record<string, ColumnKind> => (d.trial && "kinds" in d.trial ? d.trial.kinds : st.dataKinds(d.orig || d.name));
  const calcBad = (d: DraftData) => (d.calc ?? []).map((c, j) => {
    if (!c.name.trim()) return "名前を入力";
    if (colsOf(d).some((x) => x.toLowerCase() === c.name.trim().toLowerCase()) || (d.calc ?? []).findIndex((x) => x.name.trim().toLowerCase() === c.name.trim().toLowerCase()) !== j) return "同じ名前の列あり";
    if (!c.from || (c.kind === "diff" && !c.to)) return "日時の列を選択";
    return "";
  });
  const set = (i: number, patch: Partial<DraftData>) => setDefs(defs.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  const names = defs.map((d) => d.name);
  const nameOf = (id: string) => defs.find((d) => d.id === id)?.name ?? "";
  const left = defs.length < MAX_DATA ? sharedDataLeft(defs) : [];
  const bad = defs.map((d, i) => (!isDataName(d.name) ? "名前は文字で始め、文字・数字・_ のみ使用可能（__ で始まる名前は不可）" : names.indexOf(d.name) !== i ? "同じ名前のデータあり" : ""));
  const tryRun = async (i: number) => {
    const d = defs[i];
    setBusy(d.name);
    try {
      const a = await st.tryQuery(d.lang, d.text, st.wantsShapeFor("data", d.text));
      const key = d.key || guessKey(a.columns, a.rows);
      const kinds = kindsOf(a.columns, a.rows);
      setDefs((now) => now.map((x, k) => (k === i ? { ...x, key, trial: { columns: a.columns, rows: a.rows.length, note: st.spanNote(a), kinds: Object.fromEntries(a.columns.map((c, j) => [c, kinds[j]])) } } : x)));
    } catch (e) {
      setDefs((now) => now.map((x, k) => (k === i ? { ...x, trial: { error: (e as Error).message } } : x)));
    } finally {
      setBusy("");
    }
  };
  const add = () => {
    let n = defs.length + 1;
    while (names.includes(`データ${n}`)) n++;
    setDefs([...defs, { name: `データ${n}`, lang: "sql", text: "", key: "", id: newId(), orig: "" }]);
  };
  const linkOk = (l: DataLink) => nameOf(l.from) && nameOf(l.to) && l.from !== l.to && l.fromColumn && l.toColumn;
  const ok = bad.every((b) => !b) && links.every(linkOk) && defs.every((d) => calcBad(d).every((x) => !x));
  const apply = () => {
    const renames: Record<string, string> = {};
    for (const d of defs) if (d.orig && d.orig !== d.name) renames[d.orig] = d.name;
    const fixed = links.map((l) => ({ ...l, from: nameOf(l.from), to: nameOf(l.to) }));
    st.setDataDefs(defs.map(({ name, lang, text, key, time, calc, reload, clock, shared }) => ({ name, lang, text, key, ...(time ? { time } : {}), ...(shared ? { shared } : {}), ...(reload && lang === "sql" ? { reload } : {}), ...(clock && lang === "sql" ? { clock } : {}),
      ...(calc?.length ? { calc: calc.map((c) => ({ ...c, name: c.name.trim() })) } : {}) })), fixed, renames);
    close();
  };
  const column = (id: string, value: string, onChange: (v: string) => void, label: string) => {
    const d = defs.find((x) => x.id === id);
    return <ColumnSelect value={value} columns={d ? colsOf(d) : []} none="列を選択" label={label} onChange={onChange} />;
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>データ</DialogTitle>
          <DialogDescription>
            連動の元。記録 1 件が 1 行の問い（例: 観測記録の種類・活動・撮像日時・位置・ID）。開いたとき・更新のときに読み込み、ページ内の表（データの名前）に格納。 同じデータから作成したパネルどうしは、選択すると連動（ブラウザには保存しない）
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {defs.map((d, i) => {
            const cols = colsOf(d);
            const loaded = st.dataResults.value[d.orig];
            return (
              <section key={i} className="dataDef flex flex-col gap-1 rounded-md border p-2.5" aria-label={`データ「${d.name}」`}>
                <FieldRow label="名前" note="SQL では表の名前として使用">
                  <Input className="h-8 w-48" value={d.name} aria-label="データの名前" aria-invalid={Boolean(bad[i])} onChange={(e) => set(i, { name: e.target.value.trim() })} />
                  <DataBadge d={d} />
                  <span className="flex-1" />
                  <Button variant="ghost" size="xs" className="text-destructive" onClick={() => {
                    setDefs(defs.filter((_x, k) => k !== i));
                    setLinks(links.filter((l) => l.from !== d.id && l.to !== d.id));
                  }}>削除</Button>
                </FieldRow>
                {bad[i] ? <Notice tone="warn">{bad[i]}</Notice> : null}
                <FieldRow label="問い">
                  <NativeSelect size="sm" value={d.lang} disabled={Boolean(d.shared)} aria-label="データの問いの言語" onChange={(e) => set(i, { lang: e.target.value as "sql" | "sparql", trial: undefined })}>
                    <NativeSelectOption value="sql">SQL</NativeSelectOption>
                    <NativeSelectOption value="sparql">SPARQL</NativeSelectOption>
                  </NativeSelect>
                  <Button variant="outline" size="xs" disabled={!d.text.trim() || Boolean(busy)} onClick={() => void tryRun(i)}>試しに実行</Button>
                  <Textarea rows={4} className="font-mono text-xs" value={d.text} readOnly={Boolean(d.shared)} data-aoi-sql={`data-${i}`} {...(d.shared ? null : sqlField(`データ「${d.name}」の問い`, d.lang, undefined, dataPlace))} aria-label="データの問い" spellCheck={false} onChange={(e) => set(i, { text: e.target.value, trial: undefined })} />
                  {d.lang === "sql" && !d.shared ? <AoiInsert sql={d.text} onSql={(text) => set(i, { text, trial: undefined })} area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=data-${i}]`)} /> : null}
                  {!d.shared ? <ReferenceButton area={() => document.querySelector<HTMLTextAreaElement>(`[data-aoi-sql=data-${i}]`)} /> : null}
                  {(() => {
                    const minus = d.lang === "sql" && !d.shared ? dateMinus(d.text, sql.isDateIn(d.text)) : [];
                    return minus.length ? <DateMinusNotice found={minus} fixLabel="日数の差に変換" onFix={() => set(i, { text: fixDateMinus(d.text, minus), trial: undefined })} /> : null;
                  })()}
                  {d.trial ? <Note className="w-full">{"error" in d.trial ? <>{d.trial.error}<FixButton error={d.trial.error} lang={d.lang} /></> : `${d.trial.rows.toLocaleString("ja-JP")} 行・列 ${d.trial.columns.join("、")}${d.trial.note}`}</Note>
                    : loaded?.state === "done" ? <Note className="w-full">読み込み済み {loaded.rows?.toLocaleString("ja-JP")} 行</Note> : null}
                </FieldRow>
                {d.lang === "sql" ? (
                  <FieldRow label="再読み込みの間隔" note={RELOAD_NOTE}>
                    <ReloadSelect value={d.reload} onChange={(reload) => set(i, { reload })} />
                  </FieldRow>
                ) : null}
                {d.lang === "sql" && (usesTime(d.text) || d.clock) ? (
                  <FieldRow label="NOW() の時刻" note="ページの時刻にすると、時刻の変更時に、その時刻で再読み込み（衛星の位置・雲量の基準も変更）">
                    <NativeSelect size="sm" value={d.clock ? "page" : ""} aria-label="NOW() の時刻" onChange={(e) => set(i, { clock: e.target.value ? true : undefined })}>
                      <NativeSelectOption value="">実際の時刻</NativeSelectOption>
                      <NativeSelectOption value="page">ページの時刻</NativeSelectOption>
                    </NativeSelect>
                  </FieldRow>
                ) : null}
                {d.shared ? null : <FieldRow label="ID の列" note="地図・表で選択した記録を、この列の値で識別（なしの場合は結果の列で識別）">
                  <ColumnSelect value={d.key} columns={cols} none="なし" label="ID の列" onChange={(v) => set(i, { key: v })} />
                </FieldRow>}
                {st.layout.value.period && !d.shared ? (
                  <FieldRow label="期間の列" note="上の期間の切り替えで絞り込む日時の列">
                    <NativeSelect size="sm" value={d.time ?? ""} aria-label="期間の列" onChange={(e) => set(i, { time: e.target.value || undefined })}>
                      <NativeSelectOption value="">自動{st.dataStore().timeColumn(d.orig || d.name) ? `（${st.dataStore().timeColumn(d.orig || d.name)}）` : ""}</NativeSelectOption>
                      <NativeSelectOption value="-">期間で絞り込まない</NativeSelectOption>
                      {(d.time && d.time !== "-" && !cols.includes(d.time) ? [d.time, ...cols] : cols).filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
                    </NativeSelect>
                  </FieldRow>
                ) : null}
                <FieldRow label="計算列" note="日時の差・前の記録からの間隔を数の列として追加（項目・値・条件・色のルールで使用可能）">
                  <div className="flex w-full flex-col gap-1">
                    {(d.calc ?? []).map((c, j) => {
                      const kinds = kindsFor(d);
                      const dates = cols.filter((x) => kinds[x] === "date" || !(x in kinds));
                      return <CalcRow key={j} c={c} cols={cols} dates={dates} bad={calcBad(d)[j]}
                        onChange={(x) => set(i, { calc: (d.calc ?? []).map((y, k) => (k === j ? x : y)) })}
                        onRemove={() => set(i, { calc: (d.calc ?? []).filter((_y, k) => k !== j) })} />;
                    })}
                    <div>
                      <Button variant="outline" size="xs" disabled={!cols.length || (d.calc?.length ?? 0) >= MAX_CALC} onClick={() => {
                        const kinds = kindsFor(d);
                        const dates = cols.filter((x) => kinds[x] === "date");
                        const c = { kind: "diff" as const, from: dates[0] ?? "", to: dates[1] ?? "", by: "", unit: "day" as const };
                        set(i, { calc: [...(d.calc ?? []), { ...c, name: calcName(c) }] });
                      }}><PlusIcon />計算列を追加</Button>
                      {!cols.length ? <Note className="inline pl-2">列の取得後に追加可能（「試しに実行」）</Note> : null}
                    </div>
                  </div>
                </FieldRow>
              </section>
            );
          })}
          <div className="flex flex-wrap gap-1.5">
            <Button variant="outline" size="sm" onClick={add}><PlusIcon />データを追加</Button>
            {left.length ? (
              <NativeSelect size="sm" className="h-8" value="" aria-label="共通のデータを追加" onChange={(e) => {
                const x = left.find((y) => y.id === e.target.value);
                if (x) setDefs([...defs, { ...x.def, name: freeName(x.def.name, defs), id: newId(), orig: "" }]);
              }}>
                <NativeSelectOption value="">＋ 共通のデータを追加</NativeSelectOption>
                {left.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.def.name}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
          </div>
          <section className="flex flex-col gap-1.5 rounded-md border p-2.5" aria-label="結合する列">
            <h3 className="text-sm font-semibold">結合する列</h3>
            <Note>別のデータどうしを属性か位置で結合（例: 観測記録の IMAGE_ID ＝ 画像の IMAGE_ID、観測記録の SHAPE と位置が重なる 地域の SHAPE）。片方で選択すると、もう片方も対応する記録に絞り込み（位置は形状の列どうし。件数が多いと処理に時間を要する）。分類体系とは CLASS_ID か PATH で結合すると、選択した分類とその下の分類の記録に絞り込み（CLASS_ID が空の記録は KIND で照合）。撮像依頼の衛星（SATELLITES）のように複数の値が入る列は、いずれか 1 つが一致すれば対象。衛星名どうしは別名も同じ衛星として照合。MIKAGE の表のデータを追加すると、所定の組で自動的に結合</Note>
            {links.map((l, i) => {
              const setL = (patch: Partial<DataLink>) => setLinks(links.map((x, k) => (k === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="dataLink flex flex-wrap items-center gap-1.5 text-xs">
                  <NativeSelect size="sm" value={l.from} aria-label="結合するデータ（1 つ目）" onChange={(e) => setL({ from: e.target.value, fromColumn: "" })}>
                    {defs.map((d) => <NativeSelectOption key={d.id} value={d.id}>{d.name}</NativeSelectOption>)}
                  </NativeSelect>
                  {column(l.from, l.fromColumn, (v) => setL({ fromColumn: v }), "結合する列（1 つ目）")}
                  <NativeSelect size="sm" value={l.spatial ? "spatial" : "equal"} aria-label="結合方法" onChange={(e) => {
                    const spatial = e.target.value === "spatial";
                    const shape = (id: string, now: string) => (spatial ? colsOf(defs.find((d) => d.id === id)!).find((c) => /^SHAPE$/i.test(c)) ?? now : now);
                    setL({ spatial: spatial || undefined, fromColumn: shape(l.from, l.fromColumn), toColumn: shape(l.to, l.toColumn) });
                  }}>
                    <NativeSelectOption value="equal">＝（同じ値）</NativeSelectOption>
                    <NativeSelectOption value="spatial">と位置が重なる</NativeSelectOption>
                  </NativeSelect>
                  <NativeSelect size="sm" value={l.to} aria-label="結合するデータ（2 つ目）" onChange={(e) => setL({ to: e.target.value, toColumn: "" })}>
                    {defs.map((d) => <NativeSelectOption key={d.id} value={d.id}>{d.name}</NativeSelectOption>)}
                  </NativeSelect>
                  {column(l.to, l.toColumn, (v) => setL({ toColumn: v }), "結合する列（2 つ目）")}
                  <Button variant="ghost" size="icon-xs" aria-label="この結合を削除" onClick={() => setLinks(links.filter((_x, k) => k !== i))}><XIcon /></Button>
                  {!linkOk(l) ? <span className="text-destructive">別のデータと列を選択</span> : null}
                </div>
              );
            })}
            <div>
              <Button variant="outline" size="xs" disabled={defs.length < 2} onClick={() => {
                const [a, b] = [defs[0], defs[1]];
                const [fromColumn, toColumn] = guessLinkColumns(colsOf(a), colsOf(b));
                setLinks([...links, { from: a.id, fromColumn, to: b.id, toColumn }]);
              }}><PlusIcon />結合する列を追加</Button>
              <Button variant="outline" size="xs" className="ml-1.5" id="dataAutoLink" disabled={defs.length < 2} title={AUTO_LINK_NOTE} onClick={() => {
                // 読めたデータ（列がわかるもの）どうしを、決まった組で。画像と撮像依頼は依頼の履歴を足してたどる
                const known = defs.map((d) => ({ name: d.id, columns: colsOf(d) })).filter((d) => d.columns.length);
                const plan = autoLinks(known, links);
                const bridge = plan.bridge ? st.historyBridge() : null;
                const add = bridge && defs.length < MAX_DATA && !defs.some((d) => d.text === bridge.text);
                let name = bridge?.name ?? "";
                for (let n = 2; add && names.includes(name); n++) name = `${bridge!.name}${n}`;
                setLinks([...links, ...plan.links]);
                if (add) setDefs([...defs, { ...bridge!, name, id: newId(), orig: "" }]);
                setAutoNote(!plan.links.length && !add ? "新しく結合する組なし（列を取得済みのデータどうしで判定。未取得の場合は「試しに実行」）"
                  : `${plan.links.length} 組を追加${add ? `。画像と撮像依頼は「${name}」を追加して対応付け（反映後に読み込んで結合）` : ""}`);
              }}><Link2Icon />MIKAGE の表を自動で結合</Button>
              {defs.length < 2 ? <Note className="inline pl-2">データが 2 つ以上のとき</Note> : autoNote ? <Note className="inline pl-2">{autoNote}</Note> : null}
            </div>
          </section>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="dataApply" disabled={!ok} onClick={apply}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- ダッシュボードに追加 ------------------------------------------------------------------------------

export function AddDialog() {
  const adding = st.adding.value;
  const [kind, setKind] = useState<PanelKind | "data">("table");
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  useEffect(() => {
    if (!adding) return;
    setKind(adding.panel.kind);
    setTitle(adding.panel.title);
    if (!st.listing.peek()) void st.loadList();
    const it = st.item.peek();
    setTarget(it?.id && (st.editing.peek() || canSave(it)) ? it.id : "");
  }, [adding]);
  if (!adding) return null;
  const targets = (st.listing.value?.items ?? []).filter(canSave);
  const close = () => { st.adding.value = null; };
  const dataName = title.trim().replace(/[^\p{L}\p{M}\p{N}_]+/gu, "_").replace(/^(?=[\p{N}_])/u, "データ") || "データ";
  const ok = () => {
    if (kind === "data") {
      const r = sql.result.peek();
      const p = adding.panel;
      void st.addDataTo(target, { name: isDataName(dataName) ? dataName : "データ", lang: p.lang, text: p.text, key: r ? guessKey(r.columns, r.rows) : "" });
      return;
    }
    const base = adding.fromResult && kind !== adding.panel.kind ? st.panelFromResult(kind) ?? adding.panel : adding.panel;
    const [w, h] = DEFAULT_SIZE[kind];
    void st.addTo(target, { ...base, kind, title: title.trim(), w, h, number: kind === "number" ? base.number ?? { value: "", reference: "", unit: "" } : base.number, link: defaultLink(kind) });
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>ダッシュボードに追加</DialogTitle>
          <DialogDescription>問いと表示方法をパネルとして追加（結果の行は保存せず、開くたびに再読み込み）。「データ」は連動の元として追加（そこからパネルを作成）</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="追加先">
            <NativeSelect size="sm" value={target} aria-label="追加先" onChange={(e) => setTarget(e.target.value)}>
              <NativeSelectOption value="">新しいダッシュボード</NativeSelectOption>
              {targets.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.mine ? x.title : `${x.title}（${x.owner} 作成）`}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="表示方法">
            <NativeSelect size="sm" value={kind} aria-label="表示方法" onChange={(e) => setKind(e.target.value as PanelKind | "data")}>
              {PANEL_KINDS.filter(([k]) => k !== "text" && !HIDDEN_KINDS.has(k)).map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              {adding.fromResult && adding.panel.text ? <NativeSelectOption value="data">データ（連動の元）</NativeSelectOption> : null}
            </NativeSelect>
          </FieldRow>
          <FieldRow label={kind === "data" ? "名前" : "題"} note={kind === "data" ? `データの名前（SQL の表の名前）: ${dataName}` : undefined}>
            <Input className="h-8" value={title} aria-label="パネルの題" placeholder={kind === "data" ? "観測記録" : KIND_LABEL[kind]} onChange={(e) => setTitle(e.target.value)} />
          </FieldRow>
          {st.listing.value?.readOnly ? <Notice tone="warn">追加は MIKAGE から開いたときのみ可能</Notice> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>{st.writing.value === "add" ? "閉じる" : "取消"}</Button>
          <Button id="dashAddOk" disabled={Boolean(st.listing.value?.readOnly) || Boolean(st.writing.value)} onClick={ok}>
            {st.writing.value === "add" ? <><Spinner />追加中…</> : st.writing.value === "save" ? <><Spinner />保存中…</> : "追加"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
