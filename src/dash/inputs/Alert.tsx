// 入力「通報」: 選んだ観測記録を、通報の書式（設定ファイルの alertReports）の行にして（「通報文の作成…」の「通報に追加」と同じ:
// ジオフェンス・地名・国・センサーを付ける）、行を直してから「記録してコピー」（書式のとおりクリップボード・ファイル、通報の表に 1 件 1 行。
// ほかの人には通報済み）か「記録せずにコピー」。メールの設定があれば、通知の「メールを作成」と同じメールも。
// 書式の近傍の限度（nearKm）で近くの地域の名前を使った行は、色を付けて方向と距離を出す（行の文は範囲の中と同じ。2026-12-25）。
// 国の近傍は、色を付けずに方向と距離だけ出す（港や沖の船はどの国の陸の外でもあるため。2026-12-28）。
// 書くのは MIKAGE（mikage/input/alert/lines・send）。練習モードではメールソフトを開かず、中身をここに表示。
import { useEffect, useRef, useState } from "react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { status } from "../../core/esri";
import { written } from "../input-api";
import { type InputProps, useAct } from "./common";
import { type AlertFormatInfo as Format, keepLines, outputsOf } from "./forms";

interface Item {
  id: string;
  line: string;
  name: string;
  kind: string;
  reported: boolean;
  correction: string;
  /** 行に使った、記録を含まない近くの地域（「横須賀港の北東 3.2 km」）。前の MIKAGE にはない */
  near?: string[];
  /** 行に使った、記録を含まない近くの国（「日本の東 12 km」）。色は付けない。前の MIKAGE にはない */
  nearCountry?: string[];
}
interface Lines {
  format: string;
  items: Item[];
  text: string;
  notes: string[];
  missing: number;
}
interface Sent {
  said: string;
  text: string;
  notes: string[];
  mail?: { opened: boolean; practice?: boolean; subject?: string; body?: string; to?: string[]; said: string };
}

export function AlertInput({ state, wall, targets, call }: InputProps) {
  const ids = targets.map((t) => t.id);
  const formats = (state.formats as Format[] | undefined) ?? [];
  const [format, setFormat] = useState(String(state.default ?? formats[0]?.name ?? ""));
  const [read, setRead] = useState<{ key: string; v: Lines; lines: string[] } | null>(null);
  const [mail, setMail] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);
  const act = useAct();
  const seen = written.value.at;
  // 記録・書式を選び直したら、前の行は出さない（記録するのは、ここに出している行）
  const now = JSON.stringify([ids, format]);
  const got = read?.key === now ? read.v : null;
  const lines = got ? read!.lines : [];
  const setLines = (next: string[]) => setRead((r) => (r?.key === now ? { ...r, lines: next } : r));
  const shown = useRef(now);
  shown.current = now;
  useEffect(() => setSent(null), [now]);
  useEffect(() => {
    if (!ids.length) return;
    // ほかの部品が書いたあとの読み直しでは、直した行を残す（元の行が変わった記録は新しい行に）
    void act.read(() => call<Lines>("lines", { ids, format }), (v) => setRead((r) => ({ key: now, v, lines: r?.key === now ? keepLines(r.v.items, r.lines, v.items) : v.items.map((x) => x.line) })));
  }, [now, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = formats.find((x) => x.name === format);
  const edited = got ? lines.some((l, i) => l !== got.items[i]?.line) : false;
  const send = (record: boolean) => void act.run(async () => {
    const v = await call<Sent>("send", { ids: got?.items.map((x) => x.id) ?? ids, format, record, mail: record && mail, ...(edited ? { lines } : {}) });
    if (shown.current === now) setSent(v);
    status(v.said, v.mail && !v.mail.opened && !v.mail.practice ? "warn" : undefined);
  });
  const near = got?.items.filter((x) => x.near?.length).length ?? 0;
  const reported = got?.items.filter((x) => x.reported).length ?? 0;
  return (
    <div className="alertInput flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <FieldRow label="書式">
        <NativeSelect size="sm" value={format} aria-label="通報の書式" onChange={(e) => setFormat(e.target.value)}>
          {formats.map((x) => <NativeSelectOption key={x.name} value={x.name}>{x.name}</NativeSelectOption>)}
        </NativeSelect>
        <Note>出力先: {outputsOf(f, state.log === true)}</Note>
      </FieldRow>
      {!got && act.busy ? <Spinner /> : null}
      {got ? (
        <>
          <Note className="alertCount">
            {got.items.length} 件{near ? <span className="font-medium text-warning">（近傍の地域を使った行 {near} 件）</span> : null}{reported ? `（うち通報済み ${reported} 件）` : ""}{got.missing ? `。見つからない記録 ${got.missing} 件` : ""}
          </Note>
          <ul className="alertLines min-h-0 flex-1 overflow-auto rounded border">
            {got.items.map((x, i) => (
              <li key={x.id} data-record={x.id} className={cn("flex flex-col gap-0.5 border-b px-1.5 py-1 last:border-b-0", x.near?.length && "nearLine bg-warning/15")}>
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-medium" title={x.id}>{x.name || x.id}</span>
                  <span className="text-muted-foreground">{x.kind}</span>
                  {x.reported ? <Badge variant="secondary" className="reportedMark h-4 px-1 text-[10px]">通報済み</Badge> : null}
                  {x.correction ? <Badge variant="outline" className="h-4 px-1 text-[10px]" title="前の通報から変わった項目">{x.correction}</Badge> : null}
                </div>
                {x.near?.length ? <div className="nearNote text-xs text-warning">近傍: {x.near.join("、")}（範囲の中ではない。通報文では区別なし）</div> : null}
                {x.nearCountry?.length ? <div className="nearCountryNote text-xs text-muted-foreground">近傍の国: {x.nearCountry.join("、")}（範囲の中ではない。通報文では区別なし）</div> : null}
                <Input className="alertLine h-7 font-mono text-xs" value={lines[i] ?? ""} aria-label={`通報の行 ${i + 1}`} readOnly={wall}
                  onChange={(e) => setLines(lines.map((l, j) => (j === i ? e.target.value : l)))} />
              </li>
            ))}
          </ul>
          {got.notes.length ? <Notice tone="warn">{got.notes.join("。")}</Notice> : null}
          <Bar>
            <Button size="sm" className="sendAlert" disabled={wall || act.busy || !got.items.length} onClick={() => send(true)}
              title={`${outputsOf(f, state.log === true)}へ（通報の表に記録すると、ほかの人には通報済み）`}>
              {act.busy ? <Spinner /> : null}記録してコピー
            </Button>
            <Button size="sm" variant="outline" className="copyAlert" disabled={wall || act.busy || !got.items.length} onClick={() => send(false)}
              title="クリップボードへだけ（通報の表には記録しない）">記録せずにコピー</Button>
            {state.mail === true ? <Check checked={mail} disabled={wall} onChange={setMail}>メールも作成</Check> : null}
            {edited ? <Button size="xs" variant="ghost" onClick={() => setLines(got.items.map((x) => x.line))}>行を元に戻す</Button> : null}
          </Bar>
        </>
      ) : null}
      {sent ? <Note className="alertSaid">{sent.said}</Note> : null}
      {sent?.mail?.practice ? (
        <div className="practiceMail rounded border bg-muted/40 p-1.5 text-xs">
          <div>宛先: {(sent.mail.to ?? []).join(", ")}</div>
          <div>件名: {sent.mail.subject}</div>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap">{sent.mail.body}</pre>
        </div>
      ) : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
    </div>
  );
}
