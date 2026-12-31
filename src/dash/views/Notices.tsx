// 表示の部品「通知の流れ」（A15）の本体（決まりは notices.ts）。パネルを出している間、決めた間隔で設定ファイルの表から
// 決めた日数ぶんを読み（query だけ。同時に 3 つまで。ページが裏にある間は読まない）、新しい順に 1 本の流れにする。
// 最後に見た時刻より新しいものに印。「ここまで見た」でその時刻を残す（表示の好み。中身はメモリだけ）。
import { useEffect, useMemo, useRef, useState } from "react";
import { Note, Notice as Alert } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { esri } from "../../core/esri";
import { levelOfValue, levelTable, rowValue } from "../../core/classification";
import { limit, tableOver } from "../../core/limit";
import { returned } from "../../core/link";
import { store } from "../../core/util";
import { clockText, dayText } from "../../core/zone";
import * as sql from "../../ui/sql/state";
import { homeId } from "../review";
import * as st from "../state";
import { openTalk } from "../talk-state";
import {
  NOTICE_DAYS, NOTICE_EVERY, NOTICE_LABEL, NOTICE_SOURCES, PER_TABLE, type Notice, type NoticeKind, dayLabel, inListed, isNew, mergeNotices,
  noticeKindOf, noticeOf, noticeOpts, noticeWhere, publishNotices, seenKey, timeColumn,
} from "../notices";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";

const TONE: Record<NoticeKind, string> = {
  alert: "bg-destructive text-white", building: "bg-violet-600 text-white", approval: "bg-sky-600 text-white", shot: "bg-amber-500 text-white", image: "bg-emerald-600 text-white",
  comment: "bg-indigo-600 text-white", publish: "bg-teal-700 text-white",
};
const AT_ONCE = 3;
const DAY = 86_400_000;

export function NoticesView({ p, opts, wall }: ViewProps) {
  const o = noticeOpts(opts);
  const list = sql.tables.value;
  const over = limit.value;
  const sources = useMemo(() => list.flatMap((t) => {
    const kind = over && tableOver(over, t) ? null : noticeKindOf(t.kind);
    // コメントは手元のダッシュボードだけ（大画面用には出さない）
    return kind && o.kinds.includes(kind) && !(wall && kind === "comment") ? [{ t, kind }] : [];
  }), [list, o.kinds.join(","), wall, over]);
  // 公開の申請・差し戻しは、ダッシュボードの一覧から（コメントと同じく、手元のダッシュボードだけ）
  const publishes = o.kinds.includes("publish") && !wall && st.listing.value?.reviews === true;
  const [found, setFound] = useState<Record<string, Notice[]>>({});
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const key = sources.map((x) => x.t.url).join("|");
  const running = useRef(false);
  // MIKAGE につなぎ直したら、次の確認を待たずに読み直す（届かなかった表を「読めない表」のままにしない）
  const back = returned.value;

  useEffect(() => {
    let stop = false;
    let timer = 0;
    const once = async () => {
      if (stop) return;
      if (document.hidden || running.current) {
        timer = window.setTimeout(once, 5000);
        return;
      }
      running.current = true;
      setBusy(true);
      const from = Date.now() - o.days * DAY;
      const queue = [...sources];
      if (publishes && !st.listBusy.peek()) void st.loadList();
      const work = async () => {
        for (let s = queue.shift(); s && !stop; s = queue.shift()) {
          const { t, kind } = s;
          const col = timeColumn(kind, t.roles, t.columns.map((c) => c.name));
          if (!col) {
            setFailed((x) => ({ ...x, [t.url]: "時刻の列なし" }));
            continue;
          }
          try {
            const r = await esri(`${t.url}/query`, {
              where: noticeWhere(col, from, t.where), outFields: "*", returnGeometry: "false", orderByFields: `${col} DESC`, resultRecordCount: String(PER_TABLE),
            });
            const rows = ((r.features || []) as { attributes?: Record<string, unknown> }[]).map((f) => f.attributes || {}).filter((a) => {
              if (!over) return true;
              const by = new Map(Object.entries(a).map(([k, v]) => [k.toLowerCase(), v]));
              return over.allows(levelOfValue(levelTable(t), rowValue(t, (c) => by.get(c.toLowerCase()))));
            });
            const items = rows.map((a) => noticeOf(kind, a, t.roles, col, t.title || t.name)).filter((n): n is Notice => n !== null);
            if (stop) return;
            setFound((x) => ({ ...x, [t.url]: items }));
            setFailed((x) => { const { [t.url]: _gone, ...rest } = x; return rest; });
          } catch (e) {
            if (!stop) setFailed((x) => ({ ...x, [t.url]: (e as Error).message || "読み込みに失敗" }));
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, sources.length) }, work));
      running.current = false;
      if (stop) return;
      setBusy(false);
      timer = window.setTimeout(once, o.every * 1000);
    };
    void once();
    return () => { stop = true; window.clearTimeout(timer); running.current = false; };
  }, [key, o.days, o.every, round, publishes, back]);

  // 最後に見た時刻（ダッシュボードとパネルごと。表示の好み）
  const dash = st.item.value ? homeId(st.item.value) : "";
  const where = seenKey(dash, p.id);
  const [seen, setSeen] = useState<number | null>(() => Number(store.get(where)) || null);
  useEffect(() => setSeen(Number(store.get(where)) || null), [where]);
  const urls = new Set(sources.map((x) => x.t.url));
  const listed = st.listing.value?.items ?? [];
  const items = inListed(mergeNotices([...Object.entries(found).filter(([u]) => urls.has(u)).map(([, v]) => v), publishes ? publishNotices(listed, Date.now() - o.days * DAY) : []]), listed);
  // 一覧を読んだあとに作られたダッシュボードのコメント: 一覧を読み直す（ほかの人の「自分のみ」のものは出てこないので、ID ごとに 1 度だけ）
  const told = useRef(new Set<string>());
  useEffect(() => {
    const known = new Set((st.listing.peek()?.items ?? []).map((x) => x.id));
    const ids = Object.values(found).flat().flatMap((n) => (n.dash && !known.has(n.dash) && !told.current.has(n.dash) ? [n.dash] : []));
    for (const x of ids) told.current.add(x);
    if (ids.length && !st.listBusy.peek()) void st.loadList();
  }, [found]);
  const fresh = items.filter((n) => isNew(n, seen));
  const markSeen = () => {
    const at = Math.max(Date.now(), ...items.map((n) => n.at));
    store.set(where, String(at));
    setSeen(at);
  };
  const counts = new Map<NoticeKind, number>();
  for (const n of fresh) counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
  const bad = Object.entries(failed).filter(([u]) => urls.has(u));

  if (!o.kinds.length) return <Note className="m-auto">表示する種類が未選択（「編集…」で選択）</Note>;
  if (!sources.length && !publishes) return <Note className="m-auto">設定ファイルに通知の対象となる表なし（通報記録・建物の変更記録・撮像依頼の承認の記録・撮像の範囲・画像カタログ・ダッシュボードのコメント）</Note>;
  const now = Date.now();
  const today = dayText(now);
  const yesterday = dayText(now - DAY);
  let lastDay = "";
  return (
    <div className="noticePart flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <div className="noticeCounts flex flex-wrap items-center gap-1.5">
        {seen === null ? <Note>新着の印は「ここまで見た」を押した後から表示</Note> : (
          <>
            <span className={`font-medium ${wall ? "text-base" : "text-xs"}`}>新しい {fresh.length.toLocaleString("ja-JP")}</span>
            {NOTICE_SOURCES.filter(([k]) => counts.get(k)).map(([k, label]) => (
              <span key={k} data-kind={k} className={`rounded px-1.5 py-px ${TONE[k]} ${wall ? "text-sm" : "text-[11px]"}`}>{label} {counts.get(k)}</span>
            ))}
          </>
        )}
        {busy && !items.length ? <Spinner /> : null}
        <Button variant="outline" size="xs" className="ml-auto" onClick={markSeen} disabled={!items.length}>ここまで見た</Button>
        {!wall ? <Button variant="ghost" size="xs" disabled={busy} onClick={() => setRound(round + 1)}>{busy ? "確認中…" : "今すぐ確認"}</Button> : null}
      </div>
      {bad.length ? <Alert tone="warn">読み込みに失敗した表: {bad.map(([u, why]) => `${list.find((t) => t.url === u)?.title || u}（${why}）`).join("、")}</Alert> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {items.length ? (
          <ul className="flex flex-col">
            {items.map((n) => {
              const day = dayText(n.at);
              const head = day !== lastDay ? <li key={`d${day}`} className="sticky top-0 z-10 bg-background py-0.5 text-xs font-medium text-muted-foreground">{dayLabel(day, today, yesterday)}</li> : null;
              lastDay = day;
              const nw = isNew(n, seen);
              return [
                head,
                <li key={n.key} className={`noticeItem flex items-start gap-2 border-b py-1 ${nw ? "bg-primary/5" : ""}`} data-kind={n.kind} data-new={nw ? "1" : undefined} title={n.detail}>
                  <span className={`mt-0.5 w-11 shrink-0 text-right tabular-nums text-muted-foreground ${wall ? "text-sm" : "text-xs"}`}>{clockText(n.at).replace(" UTC", "")}</span>
                  <span className={`mt-0.5 shrink-0 rounded px-1.5 py-px whitespace-nowrap ${TONE[n.kind]} ${wall ? "text-xs" : "text-[11px]"}`}>{NOTICE_LABEL[n.kind]}</span>
                  <div className="min-w-0 flex-1">
                    <div className={`noticeTitle overflow-hidden text-ellipsis whitespace-nowrap ${nw ? "font-semibold" : ""} ${wall ? "text-base" : ""}`}>
                      {nw ? <span className="mr-1 inline-block size-2 rounded-full bg-primary align-middle" aria-label="新しい" /> : null}
                      {n.dash ? <button type="button" className="hover:underline" title="ダッシュボードのコメントを開く" onClick={() => void openTalk(n.dash!)}>{n.title}</button>
                        : n.draft ? <button type="button" className="hover:underline" title="確認用を開く" onClick={() => void st.openOther(n.draft!)}>{n.title}</button> : n.title}
                    </div>
                    {n.sub ? <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{n.sub}</div> : null}
                  </div>
                </li>,
              ];
            })}
          </ul>
        ) : !busy ? <Note className="py-4 text-center">直近 {o.days} 日の通知なし</Note> : null}
      </div>
      <Note className="shrink-0 text-[11px]">直近 {o.days} 日・{o.every < 60 ? `${o.every} 秒` : `${o.every / 60} 分`}ごとに確認（表ごとに新しい {PER_TABLE} 件まで）</Note>
    </div>
  );
}

/** 見え方: 出す種類・読む日数・確かめる間隔。 */
export function NoticesFields({ opts, setOpts }: ViewFieldsProps) {
  const o = noticeOpts(opts);
  const set = (next: Partial<typeof o>) => {
    const v = { ...o, ...next };
    setOpts({
      ...(v.kinds.length !== NOTICE_SOURCES.length ? { kinds: v.kinds } : {}), ...(v.days !== 3 ? { days: v.days } : {}), ...(v.every !== 60 ? { every: v.every } : {}),
    });
  };
  return (
    <div className="flex flex-col gap-1 py-1 text-sm">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {NOTICE_SOURCES.map(([k, label]) => (
          <Label key={k} className="flex items-center gap-1.5 font-normal">
            <Checkbox checked={o.kinds.includes(k)} aria-label={label}
              onCheckedChange={(v) => set({ kinds: NOTICE_SOURCES.map(([x]) => x).filter((x) => (x === k ? v === true : o.kinds.includes(x))) })} />
            {label}
          </Label>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">読み込む日数</span>
        <NativeSelect size="sm" value={String(o.days)} aria-label="読み込む日数" onChange={(e) => set({ days: Number(e.target.value) })}>
          {NOTICE_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>直近 {d} 日</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">確認の間隔</span>
        <NativeSelect size="sm" value={String(o.every)} aria-label="確認の間隔" onChange={(e) => set({ every: Number(e.target.value) })}>
          {NOTICE_EVERY.map((s) => <NativeSelectOption key={s} value={String(s)}>{s < 60 ? `${s} 秒` : `${s / 60} 分`}ごと</NativeSelectOption>)}
        </NativeSelect>
      </div>
    </div>
  );
}
