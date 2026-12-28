// 表示の部品「撮れそうにない依頼」（B3）: 期間内1回の依頼ごとに、期限までに採用になる見込み（上限シミュレーションと同じ計算を
// 設定の値で期限まで回す: 枠・年間上限・使用時間・雲量・障害を見込む）。期限切れになる依頼を赤で先頭に、理由と一緒に。
// 行を押すとその依頼をダッシュボードの選択に（入力の部品「撮像依頼の詳細」で期限の前に直せる）。ほかのパネルの選択で一覧を絞る。
// 見るだけで、台帳には書かない。
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { priorityText } from "../../request/model";
import { jstDay } from "../../request/py";
import { Stopped, exportSystems, requestStores } from "../../request/read";
import * as st from "../state";
import type { ViewProps } from "../ViewPanels";
import { type RequestOutlook, HARD_HINT, MOST_DAYS, horizonFor, outlookText, tomorrow } from "../limit-sim";
import { stopLimitJob } from "../limit-run";
import { configTurn, planData, planRun } from "../plan-data";

/** 見込みの色（期限切れは赤、未定は橙、採用は緑）。 */
const TONE: Record<RequestOutlook["outlook"], string> = {
  期限切れ: "border-destructive/50 bg-destructive/10 text-destructive",
  未定: "border-warning/50 bg-warning/10 text-warning",
  採用: "border-success/40 bg-success/10 text-success",
};

/** 設定ファイルを読み直したら、はじめから作り直す。 */
export const HardRequestsView = (props: ViewProps) => <HardRequests key={configTurn.value} {...props} />;

function HardRequests({ p, column, scope, wall }: ViewProps) {
  const stores = useMemo(() => requestStores(), []);
  const { systems } = useMemo(() => exportSystems(), []);
  const [store, setStore] = useState(stores[0]?.index ?? 0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [list, setList] = useState<RequestOutlook[] | null>(null);
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const turn = useRef(0);
  /** 一覧を出した日（日本時間）と、試算の途中か。 */
  const shownDay = useRef("");
  const running = useRef(false);

  const run = async (reload = false) => {
    const mine = ++turn.current;
    const stale = () => mine !== turn.current;
    const s = stores.find((x) => x.index === store);
    if (!s) return;
    setError("");
    setBusy("依頼・出力履歴・年間撮像上限・衛星カタログを取得中…");
    running.current = true;
    try {
      const today = jstDay(Date.now());
      const start = tomorrow();
      // 年間撮像上限は見る日の最大（60 日）の範囲で読み、日数は期限のいちばん遅い依頼まで
      const r = await planData(s, start, MOST_DAYS, reload, stale);
      if (stale()) return;
      const days = horizonFor(r.ledger.requests, start);
      const { answer, notes } = await planRun(p.id, r, start, days, systems, { kind: "outlooks", today }, {
        weather: true, reload, cancelled: stale, busy: (t: string) => { if (!stale()) setBusy(t); },
      });
      if (answer.kind !== "outlooks") return;
      setList(answer.outlooks);
      shownDay.current = today;
      setText([`${start} から ${days} 日・設定の値で試算（台帳への書き込みなし）`, ...notes].join("。"));
    } catch (e) {
      if (!(e instanceof Stopped) && !stale()) setError(`試算に失敗: ${(e as Error).message}`);
    } finally {
      if (!stale()) {
        setBusy("");
        running.current = false;
      }
    }
  };
  const again = useRef(run);
  again.current = run;

  // 開いたら 1 回（台帳を読む）。台帳を変えたら前の一覧を消して読む
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setList(null); setText(""); void run(); return () => { turn.current++; stopLimitJob(p.id); }; }, [store]);
  // 開いたまま（壁の画面など）日付が変わったら試算し直す。期限までの日数と「明日から」が前の日のまま残らないように。失敗したら 1 分後にもう一度
  useEffect(() => {
    const t = setInterval(() => {
      if (shownDay.current && shownDay.current !== jstDay(Date.now()) && !running.current) void again.current(true);
    }, 60_000);
    return () => clearInterval(t);
  }, []);

  if (!stores.length) return <Notice tone="warn">設定ファイルに撮像依頼の台帳なし（requestStores）</Notice>;
  const picked = column ? new Set(st.selections.value.filter((x) => x.panel === p.id && x.dims.length === 1 && x.dims[0] === column && !x.not).flatMap((x) => x.tuples.map((t) => String(t[0])))) : new Set<string>();
  const inScope = (o: RequestOutlook) => scope === null || scope.has(o.request.id.toUpperCase()) || scope.has(o.request.id);
  const shown = (list ?? []).filter(inScope).filter((o) => all || o.outlook !== "採用");
  const bad = (list ?? []).filter(inScope).filter((o) => o.outlook === "期限切れ").length;

  return (
    <div className="hardRequests flex h-full min-h-0 flex-col gap-1.5 text-sm">
      {!wall ? <Note>{HARD_HINT}</Note> : null}
      <Bar>
        {stores.length > 1 ? (
          <NativeSelect size="sm" value={String(store)} aria-label="撮像依頼の台帳" onChange={(e) => setStore(Number(e.target.value))}>
            {stores.map((s) => <NativeSelectOption key={s.index} value={String(s.index)}>{s.label}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
        {list ? <Badge variant={bad ? "destructive" : "secondary"} className="hardCount">期限切れの見込み {bad} 件</Badge> : null}
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />採用の見込みも表示</label>
        <Button size="sm" variant="outline" onClick={() => void run(true)} disabled={Boolean(busy)} title="依頼・出力履歴・雲量予報の最新を取得してから試算">
          <RefreshCwIcon />最新を取得
        </Button>
        {busy ? <span className="flex items-center gap-1 text-muted-foreground"><Spinner />{busy}</span> : null}
      </Bar>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {text ? <Note className="hardStatus">{text}</Note> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {list && !shown.length ? <Note>{all ? "期間内1回の有効な依頼なし" : "期限までに採用にならない見込みの依頼なし"}</Note> : null}
        <ul className="flex flex-col gap-1">
          {shown.map((o) => (
            <li key={o.request.id} data-request={o.request.id} data-outlook={o.outlook}
              className={cn("hardRow cursor-pointer rounded border px-2 py-1 hover:bg-muted", picked.has(o.request.id) && "ring-2 ring-primary")}
              title="押すと選択（Ctrl で足す）。撮像依頼の詳細で直す"
              onClick={(ev) => column && st.selectKeys(p, column, [o.request.id], o.request.name, ev.ctrlKey || ev.metaKey)}>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cn("rounded border px-1.5 text-xs font-medium", TONE[o.outlook])}>{o.outlook === "採用" ? `採用 ${o.taken}` : o.outlook}</span>
                <span className="font-medium">{o.request.name || o.request.id}</span>
                <span className="text-xs text-muted-foreground">{o.request.category}・{priorityText(o.request.priority)}{o.request.group ? `・${o.request.group}` : ""}</span>
                <span className={cn("ml-auto text-xs tabular-nums", o.left <= 2 && o.outlook !== "採用" && "font-medium text-destructive")}>期限 {o.deadline}（あと {o.left} 日）</span>
              </div>
              {o.outlook !== "採用" ? <div className="text-xs text-muted-foreground">{outlookText(o)}</div> : null}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
