// 表示の部品「AI教師データの書き出し」の本体（決まりは teach-export.ts）。観測記録のある画像の一覧から画像を選び、画像ごとの
// GeoJSON（画像ファイルの画素での回転矩形。QGIS の「観測記録をピクセル座標で書き出す」と同じ）を MIKAGE に作ってもらい、ZIP に
// まとめてブラウザで保存する。書くのはその画像の記録すべて（一部だけでは、残りの物が学習で背景になる）。行を押すとその画像を選び、
// ほかのパネルを絞る。答えはメモリだけに持ち、保存したら捨てる。
import { useEffect, useMemo, useRef, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { InlineField, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { current, highest, levelNamed } from "../../core/classification";
import { limit } from "../../core/limit";
import { part } from "../../core/parts";
import { timeText } from "../../core/zone";
import { fileStamp, saveBlob } from "../../export/save";
import * as sql from "../../ui/sql/state";
import { followDatas } from "../follow";
import * as st from "../state";
import { panelSource } from "../used";
import type { ViewProps } from "../ViewPanels";
import { waitData } from "./common";
import { type TeachAnswer, type TeachDone, askBody, chunks, fileNames, shownImages, summaryOf, teachImages, withTicks } from "./teach-export";

/** 一覧に描く行の数（超える分は数だけ。「すべて」はその分も選ぶ）。 */
const MOST_ROWS = 500;
const n = (x: number) => x.toLocaleString("ja-JP");

/** 画像ごとの GeoJSON を 1 つの ZIP に。 */
async function pack(answers: TeachAnswer[]): Promise<Blob> {
  const { default: JSZip } = await part(() => import("jszip"));
  const zip = new JSZip();
  const names = fileNames(answers.map((x) => x.name));
  answers.forEach((x, i) => zip.file(names[i], x.text ?? ""));
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
}

export function TeachExportView({ p, r, wall, call }: ViewProps) {
  const full = r?.base ?? r?.answer;
  const narrowed = r?.base ? r.answer : undefined;
  // 画像 ID の列（設定ファイルで変えた属性名でも）
  const def = st.layout.value.data.find((d) => d.name === p.data);
  const tables = sql.tables.value;
  const column = useMemo(() => (def && full ? followDatas([def], tables, () => full.columns)[0].imageColumn : ""), [def, tables, full]);
  const list = useMemo(() => (full ? teachImages(full.columns, full.rows, column) : null), [full, column]);
  // ほかのパネルの選択に合う記録の数（画像ごと）
  const hits = useMemo(() => (narrowed ? new Map(teachImages(narrowed.columns, narrowed.rows, column).images.map((x) => [x.id, x.count])) : null), [narrowed, column]);
  const [search, setSearch] = useState("");
  const [ticks, setTicks] = useState<ReadonlySet<string>>(new Set());
  const [kind, setKind] = useState("");
  const [measured, setMeasured] = useState(false);
  const [busy, setBusy] = useState<{ done: number; all: number } | null>(null);
  const [done, setDone] = useState<TeachDone | null>(null);
  const [error, setError] = useState("");
  // 今の書き出し（取り消す・パネルを閉じると番号が進み、待っていた答えは捨てる）
  const run = useRef(0);
  useEffect(() => () => { run.current++; }, []);

  // 選択に合う記録がなくても、データに画像があれば一覧の枠と選んだ画像は残す
  const wait = full?.rows.length && r?.state !== "error" ? null : waitData(p, r, "観測記録");
  if (wait) return <div className="flex h-full">{wait}</div>;
  if (!list) return null;
  if (list.problem) return <Note className="m-auto text-center">{list.problem}</Note>;

  const shown = shownImages(list.images, hits, search);
  const chosen = list.images.filter((x) => ticks.has(x.id));
  const here = shown.filter((x) => ticks.has(x.id)).length;
  const away = chosen.length - here;
  const kindNow = list.kinds.includes(kind) ? kind : "";
  const own = st.selections.value.find((x) => x.panel === p.id);
  const picked = new Set(own && own.dims.length === 1 && own.dims[0] === column ? own.tuples.map((t) => String(t[0])) : []);
  const tick = (ids: string[], on: boolean) => setTicks((had) => withTicks(had, ids, on));

  const save = async () => {
    const ids = chosen.map((x) => x.id);
    const mine = ++run.current;
    const over = () => run.current !== mine;
    setDone(null);
    setError("");
    setBusy({ done: 0, all: ids.length });
    try {
      const answers: TeachAnswer[] = [];
      for (const some of chunks(ids)) {
        answers.push(...(await call<{ images: TeachAnswer[] }>("boxes", askBody(some, kindNow, measured))).images);
        if (over()) return;
        setBusy({ done: answers.length, all: ids.length });
      }
      const made = answers.filter((x) => !x.why);
      const told = summaryOf(answers);
      if (made.length) {
        const blob = await pack(made);
        if (over()) return;
        const source = panelSource(p, told.records);
        saveBlob(`AI教師データ_${fileStamp()}.zip`, blob, { ...source, what: "web-teach", raised: highest([source.raised, ...made.map((x) => levelNamed(current.peek(), x.level))]) });
      }
      setDone(told);
      setBusy(null);
    } catch (e) {
      if (over()) return;
      setError((e as Error).message || "書き出しに失敗");
      setBusy(null);
    }
  };

  const cell = `py-1 pr-2 ${wall ? "text-sm" : "text-xs"}`;
  return (
    <div className="teachPart flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {wall ? null : (
          <label className="inline-flex items-center gap-1.5 text-xs">
            <Checkbox checked={here === 0 ? false : here === shown.length ? true : "indeterminate"} disabled={!shown.length || Boolean(busy)} aria-label="一覧の画像をすべて選択"
              onCheckedChange={(v) => tick(shown.map((x) => x.id), v === true)} />
            すべて
          </label>
        )}
        <Note className="teachCount tabular-nums">画像 {n(shown.length)} 枚{shown.length < list.images.length ? `（全 ${n(list.images.length)} 枚から）` : ""}</Note>
        {wall ? null : <Input type="search" className="ml-auto h-7 w-40 text-xs" value={search} placeholder="画像名・衛星で検索" aria-label="画像名・衛星で検索" onChange={(e) => setSearch(e.target.value)} />}
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded border">
        {shown.length ? (
          <table className="w-full">
            <thead className="sticky top-0 z-10 bg-background text-left text-xs text-muted-foreground">
              <tr className="border-b">
                {wall ? null : <th className="w-7" aria-label="選択" />}
                <th className="py-1 pr-2 pl-1 font-medium">画像</th>
                <th className="py-1 pr-2 font-medium">撮像日時</th>
                <th className="py-1 pr-2 font-medium">衛星</th>
                {hits ? <th className="py-1 pr-2 text-right font-medium whitespace-nowrap" title="他のパネルの選択に合う記録の数">該当</th> : null}
                <th className="py-1 pr-2 text-right font-medium whitespace-nowrap" title="画像の在の記録の数（消失・不在・不可は書き出しの対象外）">記録</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, MOST_ROWS).map((x) => (
                <tr key={x.id} data-image={x.id} className={`teachImage cursor-pointer border-b last:border-b-0 hover:bg-muted ${picked.has(x.id) ? "bg-primary/10" : ""}`}
                  title={`${x.name}\n押すとこの画像を選択し、他のパネルを絞り込み（Ctrl で追加）`} onClick={(e) => st.selectKeys(p, column, [x.id], x.name, e.ctrlKey || e.metaKey)}>
                  {wall ? null : (
                    <td className="pl-1.5" onClick={(e) => e.stopPropagation()}>
                      <Checkbox className="block" checked={ticks.has(x.id)} disabled={Boolean(busy)} aria-label={`${x.name} を書き出す`} onCheckedChange={(v) => tick([x.id], v === true)} />
                    </td>
                  )}
                  <td className={`${cell} w-1/2 max-w-0 overflow-hidden pl-1 text-ellipsis whitespace-nowrap`}>{x.name}</td>
                  <td className={`${cell} whitespace-nowrap tabular-nums`}>{x.t === null ? "" : timeText(x.t)}</td>
                  <td className={`${cell} whitespace-nowrap`}>{x.satellite}</td>
                  {hits ? <td className={`${cell} text-right tabular-nums`}>{n(hits.get(x.id) ?? 0)}</td> : null}
                  <td className={`${cell} text-right tabular-nums ${x.count ? "" : "text-muted-foreground"}`}>{n(x.count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Note className="py-4 text-center">{p.empty || "合う画像なし"}</Note>}
        {shown.length > MOST_ROWS ? <Note className="py-1 text-center">ほか {n(shown.length - MOST_ROWS)} 枚（条件で絞り込むと表示。「すべて」はこの分も選択）</Note> : null}
      </div>
      {wall ? null : (
        <div className="flex shrink-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <InlineField label="書き出す種別" title="基本は画像の記録すべて。1 つに絞ると、他の種別は書き出しの対象外（学習では背景として扱う）">
              <NativeSelect size="sm" value={kindNow} disabled={Boolean(busy)} aria-label="書き出す種別" onChange={(e) => setKind(e.target.value)}>
                <NativeSelectOption value="">すべて</NativeSelectOption>
                {list.kinds.map((k) => <NativeSelectOption key={k} value={k}>{k}のみ</NativeSelectOption>)}
              </NativeSelect>
            </InlineField>
            <InlineField label="長さが未計測の記録">
              <NativeSelect size="sm" value={measured ? "skip" : "class"} disabled={Boolean(busy)} aria-label="長さが未計測の記録" onChange={(e) => setMeasured(e.target.value === "skip")}>
                <NativeSelectOption value="class">分類体系の全長・全幅で書き出し</NativeSelectOption>
                <NativeSelectOption value="skip">書き出さない</NativeSelectOption>
              </NativeSelect>
            </InlineField>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {busy ? (
              <>
                <span role="status" className="teachBusy inline-flex items-center gap-1.5 text-xs tabular-nums"><Spinner className="size-3.5" />作成中 {n(busy.done)} / {n(busy.all)} 枚</span>
                <Button variant="outline" size="xs" onClick={() => { run.current++; setBusy(null); }}>取消</Button>
              </>
            ) : (
              <Button size="sm" className="teachSave" disabled={!chosen.length} onClick={() => void save()}><DownloadIcon />ZIP で保存{chosen.length ? `（${n(chosen.length)} 枚）` : ""}</Button>
            )}
            {!busy && chosen.length ? <Button variant="ghost" size="xs" onClick={() => setTicks(new Set())}>選択を解除</Button> : null}
            <Note className="teachAway">{away ? `一覧に表示していない選択中の ${n(away)} 枚も保存` : chosen.length ? "画像ごとに GeoJSON 1 つ。画像ファイルは含まない" : "書き出す画像にチェックを入れる"}</Note>
          </div>
          {limit.value ? <Note>表示の上限（{limit.value.name}）を超える画像・記録は対象外</Note> : null}
          {error ? <Notice tone="bad">{error}（保存なし）</Notice> : null}
          {done ? <Done x={done} /> : null}
        </div>
      )}
    </div>
  );
}

function Done({ x }: { x: TeachDone }) {
  return (
    <Notice tone={x.failed.length ? "warn" : "info"} className="teachDone max-h-32 overflow-auto">
      <div className="font-medium">{x.images ? `保存: 画像 ${n(x.images)} 枚・記録 ${n(x.records)} 件` : "保存なし（書き出し可能な画像なし）"}</div>
      {x.notes.map((t) => <div key={t}>{t}</div>)}
      {x.failed.length ? <div className="mt-0.5 font-medium">書き出しに失敗した画像 {n(x.failed.length)} 枚</div> : null}
      {x.failed.map((f) => <div key={f.name}>{f.name}: {f.why}</div>)}
    </Notice>
  );
}
