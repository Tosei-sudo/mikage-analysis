// 「書き出す ▸ 観測記録の報告書…」（設計 A12）: 期間・分類・確度を選び、MIKAGE の観測記録の報告書と同じ形の 1 つの HTML
// （src/obs/report.ts）を保存する、または印刷（PDF に保存）。地図はダッシュボードの地図のパネルの今の見た目（MIKAGE が
// その時の地図を入れるのと同じ）。読むのは MIKAGE の表（観測記録・不可範囲）の query だけ。作った報告書はブラウザに残さない。
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { FileDownIcon, PrinterIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { S } from "../core/data";
import { serverRoot, status, tokens } from "../core/esri";
import { dayText, msOfText } from "../core/zone";
import { levelFor, tellSaved } from "../core/audit";
import { usedAll } from "../core/classification";
import { saveText, type Source } from "../export/save";
import * as sql from "../ui/sql/state";
import { type Obs, type ObsArea, markedPage, reportFileName, reportHtml, reportOptions, selectForReport } from "../obs/report";
import { snapshot } from "./board-export";
import { KIND_LABEL } from "./model";
import { periodRange } from "./period";
import { OBS_TABLE, areasOfRows, kindChoices, levelsOf, obsOfRows, reportSql, reportUsed } from "./report";
import { panelTitle } from "./PanelExtras";
import * as st from "./state";
import { usedOfPanel } from "./used";
import { reportOpen } from "./opens";
import { useHalfDay } from "../ui/half-day";

interface Loaded {
  records: Obs[];
  areas: ObsArea[];
  /** 不可範囲を読めなかった理由（"" は読めた・表がない）。 */
  areaNote: string;
}

type Src = { url: string; label: string };
const obsSource = (): Src | null => (S.cfg?.srcs?.get(OBS_TABLE) ?? [])[0] ?? null;

/** 地図のパネルの今の見た目（道具のボタンは除く）。描けなければ null。 */
async function mapPicture(id: string): Promise<string | null> {
  const host = document.querySelector<HTMLElement>(`section[data-panel="${id}"] .panelMap`)?.parentElement;
  if (!host) return null;
  const hidden = [...host.querySelectorAll<HTMLElement>(".mapTools, .ol-zoom, .ol-rotate")];
  for (const x of hidden) x.style.setProperty("display", "none");
  try {
    return (await snapshot(host, 2, "#ffffff")).toDataURL("image/png");
  } catch {
    return null;
  } finally {
    for (const x of hidden) x.style.removeProperty("display");
  }
}

/** 報告書を印刷する（見えない枠に入れて印刷の窓を出す。PDF は印刷の窓で「PDF に保存」）。 */
function printHtml(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  frame.srcdoc = html;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return;
    w.addEventListener("afterprint", () => frame.remove(), { once: true });
    w.focus();
    w.print();
  };
  document.body.appendChild(frame);
}

export function ReportDialog() {
  const open = reportOpen.value;
  const maps = st.layout.value.panels.filter((p) => p.kind === "map");
  const levels = useMemo(() => levelsOf(S.cfg?.raw), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [title, setTitle] = useState("観測報告");
  const [lo, setLo] = useState("");
  const [hi, setHi] = useState("");
  const [kind, setKind] = useState("");
  const [confidence, setConfidence] = useState("");
  const [map, setMap] = useState("");
  const [flows, setFlows] = useState(true);
  const [areas, setAreas] = useState(true);
  const [records, setRecords] = useState(false);
  const [author, setAuthor] = useState("");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const { half, box } = useHalfDay();
  // 開いたとき: 期間はダッシュボードの期間（なければ直近 30 日）、地図ははじめの地図のパネル、記録を読む
  useEffect(() => {
    if (!open) return;
    const [a, b] = periodRange(st.period.peek());
    const now = Date.now();
    setLo(a || dayText(now - 29 * 86_400_000));
    setHi(b || dayText(now));
    setMap(st.layout.peek().panels.find((p) => p.kind === "map")?.id ?? "");
    const src = obsSource();
    setAuthor((src && (tokens.get(serverRoot(src.url)) as { user?: string } | undefined)?.user) || "");
    setLoaded(null);
    setError("");
    if (!st.resolver().has(OBS_TABLE)) {
      setError("設定ファイルに観測記録の表なし");
      return;
    }
    let gone = false;
    void (async () => {
      try {
        const q = reportSql(st.resolver());
        const a = await sql.query("sql", q.records, {}, { force: true });
        let got: ObsArea[] = [];
        let areaNote = "";
        if (q.areas) {
          try {
            const b = await sql.query("sql", q.areas, {}, { force: true });
            got = areasOfRows(b.columns, b.rows);
          } catch (e) {
            areaNote = `不可範囲の取得に失敗（${(e as Error).message}）`;
          }
        }
        if (!gone) setLoaded({ records: obsOfRows(a.columns, a.rows), areas: got, areaNote });
      } catch (e) {
        if (!gone) setError((e as Error).message);
      }
    })();
    return () => { gone = true; };
  }, [open]);
  const options = useMemo(() => {
    const start = lo ? msOfText(lo) : null;
    const end = hi ? msOfText(hi) : null;
    return reportOptions({ title, start, end: end === null ? null : end + 86_399_999, kind, confidence, map: Boolean(map), flows, areas, records });
  }, [title, lo, hi, kind, confidence, map, flows, areas, records]);
  // 期間が打ちかけの間は作らない（空の日付は「期限なし」になり、全部の記録の報告書になる）
  const picked = useMemo(() => (loaded && !half ? selectForReport(loaded.records, loaded.areas, options, levels) : null), [loaded, options, levels, half]);
  const kinds = useMemo(() => (loaded ? kindChoices(loaded.records) : []), [loaded]);
  if (!open) return null;
  const close = () => { reportOpen.value = false; };
  const make = async (how: "save" | "print") => {
    if (!picked) return;
    setBusy(how === "save" ? "作成中…" : "印刷の準備中…");
    try {
      const made = Date.now();
      const picture = map ? await mapPicture(map) : null;
      const html = reportHtml(picked, options, { store: obsSource()?.label || "MIKAGE の観測記録", author: author.trim(), made, map: picture });
      // 地図のパネルを入れたら、その表も
      const p = map ? st.panelById(map) : undefined;
      const source: Source = { what: "web-report", used: usedAll([reportUsed(picked, options), p ? usedOfPanel(p) : null]), count: picked.records.length };
      const page = markedPage(html, levelFor(source));
      if (how === "save") {
        saveText(reportFileName(title, made), page, "text/html", source);
        status(`報告書を保存（記録 ${picked.records.length} 件）`);
      } else {
        printHtml(page);
        void tellSaved(`印刷: ${title}`, new Blob([page]), source);
      }
      if (map && !picture) status("地図は画像への変換に失敗したため、報告書に含まれない", "warn");
    } finally {
      setBusy("");
    }
  };
  const field = (label: string, body: ReactNode) => (
    <div className="flex items-center gap-2 text-sm"><span className="w-[4.5rem] shrink-0 text-muted-foreground">{label}</span>{body}</div>
  );
  const check = (id: string, label: string, on: boolean, set: (v: boolean) => void) => (
    <label htmlFor={id} className="flex items-center gap-1.5 text-sm"><Checkbox id={id} checked={on} onCheckedChange={(v) => set(v === true)} />{label}</label>
  );
  const inPeriod = picked ? picked.records.length : 0;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>観測記録の報告書</DialogTitle>
          <DialogDescription>期間・分類・確度を指定した記録を 1 ページに出力（概要・数・地図・対象物ごとの流れ・不可範囲・記録・画像）。MIKAGE の観測記録の報告書と同じ形。HTML で保存、または印刷（PDF に保存）</DialogDescription>
        </DialogHeader>
        <div className="reportForm flex flex-col gap-2">
          {field("題", <Input id="reportTitle" className="h-8" value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />)}
          {field("期間", (
            <div className="flex items-center gap-1" {...box}>
              <Input id="reportFrom" type="date" className="h-8 w-40" value={lo} aria-label="期間の開始" onChange={(e) => setLo(e.target.value)} />〜
              <Input id="reportTo" type="date" className="h-8 w-40" value={hi} aria-label="期間の終了" onChange={(e) => setHi(e.target.value)} />
            </div>
          ))}
          {field("分類", (
            <NativeSelect id="reportKind" size="sm" value={kind} aria-label="分類" onChange={(e) => setKind(e.target.value)}>
              <NativeSelectOption value="">すべて</NativeSelectOption>
              {kinds.map((k) => <NativeSelectOption key={k} value={k}>{k} 以下</NativeSelectOption>)}
            </NativeSelect>
          ))}
          {field("確度", (
            <NativeSelect id="reportConfidence" size="sm" value={confidence} aria-label="確度" onChange={(e) => setConfidence(e.target.value)}>
              <NativeSelectOption value="">すべて（確度なしも含む）</NativeSelectOption>
              {levels.map((l) => <NativeSelectOption key={l} value={l}>{l} 以上</NativeSelectOption>)}
            </NativeSelect>
          ))}
          {field("地図", (
            <NativeSelect id="reportMap" size="sm" value={map} aria-label="地図" onChange={(e) => setMap(e.target.value)}>
              <NativeSelectOption value="">含めない</NativeSelectOption>
              {maps.map((p) => <NativeSelectOption key={p.id} value={p.id}>{panelTitle(p) || KIND_LABEL[p.kind]}（現在の見た目）</NativeSelectOption>)}
            </NativeSelect>
          ))}
          {field("含める項目", (
            <div className="flex flex-wrap gap-3">
              {check("reportFlows", "対象物ごとの流れ", flows, setFlows)}
              {check("reportAreas", "不可範囲", areas, setAreas)}
              {check("reportRecords", "記録一覧", records, setRecords)}
            </div>
          ))}
          {field("作成者", <Input id="reportAuthor" className="h-8" value={author} maxLength={60} placeholder="（なし）" onChange={(e) => setAuthor(e.target.value)} />)}
          {error || half ? <Notice tone="bad">{error || half}</Notice> : !loaded ? <Note className="flex items-center gap-1.5"><Spinner className="size-3" />観測記録を読み込み中…</Note> : (
            <Note className="reportCount">
              期間の記録 {inPeriod.toLocaleString("ja-JP")} 件・対象物 {picked?.flows.length.toLocaleString("ja-JP")} 件・画像 {picked?.images.length.toLocaleString("ja-JP")} 枚
              {areas && picked?.areas.length ? `・不可範囲 ${picked.areas.length.toLocaleString("ja-JP")} 件` : ""}
              （読み込んだ記録 {loaded.records.length.toLocaleString("ja-JP")} 件）
            </Note>
          )}
          {loaded?.areaNote ? <Note className="text-destructive">{loaded.areaNote}</Note> : null}
          {!maps.length ? <Note>地図を含めるには、ダッシュボードに地図のパネルの配置が必要（観測記録の印・不可範囲を重ねて表示）</Note> : null}
        </div>
        <DialogFooter>
          {busy ? <Note className="mr-auto flex items-center gap-1.5"><Spinner className="size-3" />{busy}</Note> : null}
          <Button variant="outline" onClick={close}>閉じる</Button>
          <Button id="reportPrint" variant="outline" disabled={!picked || Boolean(busy)} onClick={() => void make("print")}><PrinterIcon />印刷（PDF）</Button>
          <Button id="reportSave" disabled={!picked || Boolean(busy)} onClick={() => void make("save")}><FileDownIcon />HTML で保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
