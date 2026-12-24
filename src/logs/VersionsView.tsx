// ログ分析の「MIKAGE のバージョン」（tsudo 2026-12-24）: 人と PC ごとの最後の起動のバージョンと、バージョンごとの台数。
// 監査ログの起動の行から（state.ts の versions）。読むだけ。
import type { ReactNode } from "react";
import { computed, signal } from "@preact/signals-react";
import { DownloadIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Note, Notice, Section } from "@/components/app";
import { cn } from "@/lib/utils";
import { timeText } from "../core/zone";
import { fileStamp, saveCsv } from "../export/save";
import { csvText } from "../sql/csv";
import * as st from "./state";
import { VERSION_COLUMNS, pick, qgisText, toolText, versionRow, versionText, type State } from "./versions";

const search = signal("");
const onlyOld = signal(false);
/** 右の欄で選んだバージョン（null はすべて。読み直してなくなったら、すべて）。 */
const picked = signal<string | null>(null);
const chosen = computed(() => (st.versions.value.groups.some((g) => g.version === picked.value) ? picked.value : null));

const TONE: Record<State, string> = { old: "font-semibold text-warning", unsure: "text-muted-foreground", latest: "font-semibold text-success" };
const TH = "sticky top-0 z-[1] h-7 whitespace-nowrap border-b bg-muted px-2 text-left font-semibold";
const TD = "h-7 overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-2";
const many = (n: number) => n.toLocaleString("ja-JP");
/** 年を略した日時（MM-DD HH:MM）。 */
const shortTime = (ms: number) => timeText(ms).slice(5);

export function VersionsView({ files }: { files: ReactNode }) {
  return (
    <>
      <Top files={files} />
      <div className="flex min-h-0 flex-1">
        <People />
        <aside className="w-[26rem] shrink-0 overflow-auto border-l bg-background" aria-label="バージョンごとの台数"><Groups /></aside>
      </div>
    </>
  );
}

function Top({ files }: { files: ReactNode }) {
  const v = st.versions.value;
  const s = st.start.value;
  const read = st.usesRead.value;
  const problems = [st.startError.value, ...st.usesProblems.value].filter(Boolean);
  return (
    <div className="flex flex-col gap-1.5 border-b px-3 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground" role="status" aria-label="バージョンのまとめ">
        <span>{many(v.people)} 人・{many(v.computers)} 台{read ? `（${timeText(read.from)} 〜 ${timeText(read.at)} に使用）` : ""}</span>
        {v.latest ? <span>{v.latest.made === null ? "いちばん新しい番号" : "最新"}: <b className="font-semibold text-foreground">{versionText(v.latest)}</b> {many(v.latestComputers)} 台</span> : null}
        {v.oldComputers ? <span className="font-semibold text-warning">古いバージョン {many(v.oldComputers)} 台</span> : null}
      </div>
      {files}
      {s && !s.shared ? <Notice className="py-1.5 text-xs">監査ログの送信先フォルダの設定がないため、この PC の分だけ表示。全員の分を見るには、設定ファイルの auditLog の folder に共有フォルダを指定するか、ほかの PC の監査ログを「ファイルを追加…」で選択</Notice> : null}
      {problems.length ? <Notice tone="warn" className="py-1.5 text-xs">{problems.join("\n")}</Notice> : null}
    </div>
  );
}

function People() {
  const { rows } = st.versions.value;
  const list = pick(rows, search.value, onlyOld.value, chosen.value);
  const save = () => saveCsv(`MIKAGEのバージョン_${fileStamp()}.csv`, csvText(VERSION_COLUMNS, list.map(versionRow)), { what: "web-log", used: st.usedOf([]), count: list.length });
  return (
    <section aria-label="利用者ごとのバージョン" className="flex min-h-0 min-w-0 flex-1 flex-col px-3 py-2">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-xs font-semibold">利用者ごとのバージョン</h3>
        <span className="text-xs text-muted-foreground" aria-label="行の数">{many(list.length)} 行</span>
        <span className="flex-1" />
        <Check className="text-xs" checked={onlyOld.value} onChange={(v) => { onlyOld.value = v; }}>古いバージョンだけ</Check>
        <Input type="search" className="h-7 w-56 text-xs" placeholder="文字で絞り込み" aria-label="文字で絞り込み" value={search.value} onChange={(e) => { search.value = e.target.value; }} />
        <Button variant="outline" size="sm" disabled={!list.length} onClick={save} title="出ている行を CSV に保存"><DownloadIcon />CSV で保存…</Button>
      </div>
      {list.length ? (
        <div className="min-h-0 overflow-auto rounded-md border bg-surface">
          <table className="w-full border-collapse text-xs">
            <thead><tr>{["人", "PC", "MIKAGE のバージョン", "状態", "QGIS", "最後の起動", "最後の記録"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.key} data-state={r.state} className="hover:bg-muted/60">
                  <td className={TD}>{r.user || "不明"}{r.tool ? <Badge variant="outline" className="ml-1.5 h-4 px-1.5 text-[10px]" title="QGIS なしで動く処理">{toolText(r.tool)}</Badge> : null}</td>
                  <td className={TD}>{r.computer || "不明"}</td>
                  <td className={cn(TD, "tabular-nums")} title={r.version || undefined}>{versionText(r.parsed, r.version)}</td>
                  <td className={cn(TD, TONE[r.state])} title={r.why}>{r.stateText}</td>
                  <td className={cn(TD, "tabular-nums")} title={r.qgis || undefined}>{qgisText(r.qgis) || "—"}</td>
                  <td className={cn(TD, "tabular-nums")} title={r.started === null ? undefined : timeText(r.started, true)}>{r.started === null ? "不明" : shortTime(r.started)}</td>
                  <td className={cn(TD, "tabular-nums")} title={timeText(r.last, true)}>{shortTime(r.last)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Note>{st.usesBusy.value ? "読み取り中…" : rows.length ? "条件に合う行なし" : st.usesRead.value ? "この期間に MIKAGE を使った記録なし" : ""}</Note>}
    </section>
  );
}

function Groups() {
  const { groups } = st.versions.value;
  const unsure = groups.some((g) => g.parsed?.made === null);
  return (
    <Section title="バージョンごとの台数" actions={chosen.value === null ? undefined : <Button variant="ghost" size="xs" onClick={() => { picked.value = null; }}>絞り込みを解除</Button>}>
      {groups.length ? (
        <div className="overflow-x-auto rounded-md border bg-surface">
          <table className="w-full border-collapse text-xs">
            <thead><tr><th className={TH}>MIKAGE のバージョン</th><th className={cn(TH, "text-right")}>台数</th><th className={TH}>最後の記録</th></tr></thead>
            <tbody>
              {groups.map((g) => {
                const on = chosen.value === g.version;
                const toggle = () => { picked.value = on ? null : g.version; };
                return (
                  <tr key={g.version} aria-selected={on} tabIndex={0} title="左の一覧をこのバージョンだけに絞り込み" onClick={toggle} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}
                    className={cn("cursor-pointer outline-none hover:bg-muted/60 focus-visible:bg-muted", on && "bg-accent hover:bg-accent")}>
                    <td className={cn(TD, "tabular-nums")}>{versionText(g.parsed, g.version)}{g.state === "latest" ? <span className="ml-1.5 font-semibold text-success">最新</span> : null}</td>
                    <td className={cn(TD, "text-right tabular-nums")}>{many(g.computers)}</td>
                    <td className={cn(TD, "tabular-nums")}>{shortTime(g.last)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <Note className="mt-2 leading-relaxed">
        「最新」は、読んだログの中でいちばん新しいバージョン。かっこの中は作成日時。
        {unsure ? "「日時なし」は zip で直接配ったもので、同じ番号どうしの新旧は見分けられない。" : ""}
        期間の中で使っていない人は出ない。
      </Note>
    </Section>
  );
}
