// 表示の部品「上限シミュレーション」（A6）: システムの 1 日の上限・使うシステムを変えると、今後の日に枠超過・次のシステムへ回送・
// 期限切れが何件になるか（MIKAGE の「撮像依頼 ▸ 上限シミュレーション…」と同じ計算・言い方。台帳には書かない）。
// 計算はこのページ（src/request の simulate。MIKAGE の Python と同じ答えかを CI で比べる）。依頼・出力履歴・年間撮像上限は
// このページが ArcGIS から読む（query だけ）。期限切れの行を押すと、その依頼をダッシュボードの選択に（詳細・表・地図へ）。
import { useEffect, useMemo, useRef, useState } from "react";
import { CalculatorIcon, RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CATEGORIES } from "../../request/rows";
import { Stopped, exportSystems, requestStores } from "../../request/read";
import { changedSystems } from "../../request/simulate";
import * as st from "../state";
import type { ViewProps } from "../ViewPanels";
import {
  DAY_COLUMNS, DEFAULT_DAYS, EXPIRED_COLUMNS, type ExpiredRow, HINT, MOST_DAYS, SYSTEM_COLUMNS, type SummaryRow, type SystemRow, changesOf,
  doneText, rowsChanged, systemRows, tomorrow,
} from "../limit-sim";
import { stopLimitJob } from "../limit-run";
import { cloudConfig, configTurn, forecastUsable, planData, planRun } from "../plan-data";
import { Num } from "./common";

interface Ran {
  sums: SummaryRow[];
  days: { cells: (string | number)[]; expired: number }[];
  expired: ExpiredRow[];
  text: string;
}

/** 表のセル（数は右寄せ）。 */
const cellCls = (v: unknown) => cn("border-b px-1.5 py-0.5 whitespace-nowrap", typeof v === "number" && "text-right tabular-nums");

/** 設定ファイルを読み直したら、はじめから作り直す。 */
export const LimitSimView = (props: ViewProps) => <LimitSim key={configTurn.value} {...props} />;

function LimitSim({ p, column, wall, opts }: ViewProps) {
  const stores = useMemo(() => requestStores(), []);
  const { systems, problems: systemProblems } = useMemo(() => exportSystems(), []);
  const labels = useMemo(() => new Map(systems.map((s) => [s.system, s.label])), [systems]);
  const [store, setStore] = useState(stores[0]?.index ?? 0);
  /** はじめの開始日（明日）。手で変えていなければ、試算のときの明日にする（開いたままで日付が変わる）。 */
  const given = useRef(tomorrow());
  const [start, setStart] = useState(given.current);
  const [days, setDays] = useState(() => {
    const n = Number(opts.days);
    return Number.isInteger(n) && n >= 1 && n <= MOST_DAYS ? n : DEFAULT_DAYS;
  });
  const [rows, setRows] = useState<SystemRow[]>(() => systemRows(systems));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ran, setRan] = useState<Ran | null>(null);
  const [tab, setTab] = useState("sum");
  const canWeather = useMemo(() => forecastUsable(cloudConfig()), []);
  const [weather, setWeather] = useState(canWeather);
  const turn = useRef(0);
  useEffect(() => () => { turn.current++; stopLimitJob(p.id); }, [p.id]);

  const run = async (reload = false) => {
    const mine = ++turn.current;
    const stale = () => mine !== turn.current;
    const s = stores.find((x) => x.index === store);
    if (!s) return;
    setError("");
    const from = start === given.current ? tomorrow() : start;
    if (from !== start) {
      given.current = from;
      setStart(from);
    }
    try {
      setBusy("依頼・出力履歴・年間撮像上限・衛星カタログを取得中…");
      const r = await planData(s, from, days, reload, stale);
      if (stale()) return;
      const tried = changedSystems(systems, changesOf(rows));
      const { answer, notes } = await planRun(p.id, r, from, days, systems, { kind: "limits", tried, labels: [...labels] }, {
        weather: weather && canWeather, reload, cancelled: stale, busy: (t: string) => { if (!stale()) setBusy(t); },
      });
      if (answer.kind !== "limits") return;
      setRan({ sums: answer.sums, days: answer.days, expired: answer.expired, text: doneText(from, days, r.ledger.requests.length, systems.length, notes) });
    } catch (e) {
      if (!(e instanceof Stopped) && !stale()) setError(`試算に失敗: ${(e as Error).message}`);
    } finally {
      if (!stale()) setBusy("");
    }
  };

  // 台帳を変えたら、前の台帳の試算を止めて結果も消す
  const changeStore = (index: number) => {
    turn.current++;
    stopLimitJob(p.id);
    setStore(index);
    setRan(null);
    setError("");
    setBusy("");
  };
  const setRow = (i: number, patch: Partial<SystemRow>) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const pick = (id: string, name: string, add: boolean) => {
    if (column) st.selectKeys(p, column, [id], name, add);
  };

  if (!stores.length) return <Notice tone="warn">設定ファイルに撮像依頼の台帳なし（requestStores）</Notice>;
  const sums = ran?.sums ?? [];
  const daily = ran?.days ?? [];
  const expired = ran?.expired ?? [];
  const changed = rowsChanged(rows, systems);

  return (
    <div className="limitSim flex h-full min-h-0 flex-col gap-1.5 text-sm">
      {!wall ? <Note>{HINT}</Note> : null}
      <Bar>
        {stores.length > 1 ? (
          <NativeSelect size="sm" value={String(store)} aria-label="撮像依頼の台帳" onChange={(e) => changeStore(Number(e.target.value))}>
            {stores.map((s) => <NativeSelectOption key={s.index} value={String(s.index)}>{s.label}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
        <label className="flex items-center gap-1">開始日（日本時間）
          <Input type="date" className="h-7 w-36" value={start} aria-label="開始日" onChange={(e) => e.target.value && setStart(e.target.value)} />
        </label>
        <label className="flex items-center gap-1">日数
          <Num value={days} min={1} max={MOST_DAYS} step="1" int width="w-16" label="日数" onChange={setDays} />
        </label>
        <label className="flex items-center gap-1" title={canWeather ? "予報のある日のみ雲量で見送り・優先度に反映。予報のない日は晴れとして計算" : "雲量の予報の設定なし（cloudForecast）、またはファイルの予報（MIKAGE が読み込み）"}>
          <Checkbox checked={weather} disabled={!canWeather} aria-label="雲量予報を考慮" onCheckedChange={(v) => setWeather(v === true)} />雲量予報を考慮
        </label>
        <Button size="sm" onClick={() => void run()} disabled={Boolean(busy)} data-act="run"><CalculatorIcon />試算</Button>
        <Button size="sm" variant="outline" onClick={() => setRows(systemRows(systems))} disabled={!changed}><RotateCcwIcon />設定の値に戻す</Button>
        <Button size="sm" variant="outline" onClick={() => void run(true)} disabled={Boolean(busy)} title="依頼・出力履歴・雲量予報の最新を取得してから試算">
          <RefreshCwIcon />最新を取得
        </Button>
        {busy ? <span className="flex items-center gap-1 text-muted-foreground"><Spinner />{busy}</span> : null}
      </Bar>
      {systemProblems.length ? <Notice tone="warn">{systemProblems.slice(0, 3).join("\n")}</Notice> : null}
      <div className="max-h-[40%] shrink-0 overflow-auto rounded border" title="上限は空欄で制限なし">
        <table className="limitSystems w-full text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>{SYSTEM_COLUMNS.map((c) => <th key={c} className="px-1.5 py-1 text-left font-medium">{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.system} data-system={r.system}>
                <td className="px-1.5"><Checkbox checked={r.use} aria-label={`${r.label}を使用`} onCheckedChange={(v) => setRow(i, { use: v === true })} /></td>
                <td className="px-1.5 whitespace-nowrap">{r.label}</td>
                {(["count", "scenes"] as const).map((k) => (
                  <td key={k} className="px-1"><Input className="h-6 w-16 text-xs" inputMode="numeric" value={r[k]} aria-label={`${r.label}の${k === "count" ? "件数上限" : "枚数上限"}`}
                    onChange={(e) => setRow(i, { [k]: e.target.value })} /></td>
                ))}
                {CATEGORIES.map((c) => (
                  <td key={c} className="px-1"><Input className="h-6 w-16 text-xs" inputMode="numeric" value={r.quota[c] ?? ""} aria-label={`${r.label}の${c}枠`}
                    onChange={(e) => setRow(i, { quota: { ...r.quota, [c]: e.target.value } })} /></td>
                ))}
              </tr>
            ))}
            {!rows.length ? <tr><td colSpan={SYSTEM_COLUMNS.length} className="px-1.5 py-1 text-muted-foreground">出力するシステムなし（管理者に連絡: requestExports）</td></tr> : null}
          </tbody>
        </table>
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {ran ? <Note className="limitSimStatus">{ran.text}</Note> : null}
      {ran ? (
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1">
          <TabsList>
            <TabsTrigger value="sum">合計</TabsTrigger>
            <TabsTrigger value="days">日ごと</TabsTrigger>
            <TabsTrigger value="expired">期限切れ（{expired.length}）</TabsTrigger>
          </TabsList>
          <TabsContent value="sum" className="min-h-0 overflow-auto">
            <table className="limitSum text-xs">
              <thead><tr>{["項目", "設定の値", "試算", "差"].map((c) => <th key={c} className="px-1.5 py-1 text-left font-medium">{c}</th>)}</tr></thead>
              <tbody>
                {sums.map((s) => (
                  <tr key={s.label}>
                    <td className={cellCls("")}>{s.label}</td>
                    <td className={cellCls(0)}>{s.base}</td>
                    <td className={cellCls(0)}>{s.trial}</td>
                    <td className={cn(cellCls(0), s.worse === true && "text-destructive", s.worse === false && "text-success")}>{s.diff}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TabsContent>
          <TabsContent value="days" className="min-h-0 overflow-auto">
            <table className="limitDays text-xs">
              <thead className="sticky top-0 bg-background"><tr>{DAY_COLUMNS.map((c) => <th key={c} className="px-1.5 py-1 text-left font-medium">{c}</th>)}</tr></thead>
              <tbody>
                {daily.map((d) => (
                  <tr key={String(d.cells[0])}>
                    {d.cells.map((v, i) => (
                      <td key={i} className={cn(cellCls(v), DAY_COLUMNS[i] === "期限切れ" && d.expired > 0 && "font-medium text-destructive")}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TabsContent>
          <TabsContent value="expired" className="min-h-0 overflow-auto">
            {expired.length ? (
              <table className="limitExpired text-xs">
                <thead className="sticky top-0 bg-background"><tr>{EXPIRED_COLUMNS.map((c) => <th key={c} className="px-1.5 py-1 text-left font-medium">{c}</th>)}</tr></thead>
                <tbody>
                  {expired.map((e) => (
                    <tr key={e.id} data-request={e.id} className={cn(column && "cursor-pointer hover:bg-muted")} title={column ? "押すと選択（Ctrl で追加）" : undefined}
                      onClick={(ev) => pick(e.id, e.cells[1], ev.ctrlKey || ev.metaKey)}>
                      {e.cells.map((v, i) => <td key={i} className={cellCls(v)}>{v}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Note>期限切れなし</Note>}
          </TabsContent>
        </Tabs>
      ) : !busy ? <Note>「試算」で、設定の値と表の値の両方を計算して比較</Note> : null}
    </div>
  );
}
