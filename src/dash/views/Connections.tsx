// 表示の部品「接続の状態」の本体（決まりは connections.ts）。パネルを出している間、決めた間隔で設定ファイルの表ごとに
// レイヤーの情報を聞く（同時に 4 つまで。ページが裏にある間は聞かない）。悪いものが上。
import { useEffect, useRef, useState } from "react";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { esri } from "../../core/esri.js";
import { limit, tableOver } from "../../core/limit";
import { valueText } from "../../core/zone";
import * as sql from "../../ui/sql/state";
import {
  CONN_EVERY, CONN_LABEL, CONN_SLOW, type ConnCheck, type ConnState, agoText, checked, connCounts, connGroups, connOpts, connState,
} from "../connections";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";

const TONE: Record<ConnState, string> = {
  down: "bg-destructive text-white", slow: "bg-amber-500 text-white", ok: "bg-emerald-600 text-white", wait: "bg-muted text-muted-foreground",
};
const MOST_AT_ONCE = 4;

export function ConnectionsView({ opts, wall }: ViewProps) {
  const o = connOpts(opts);
  // 表示の上限を超える表は、名前も更新の日時も出さない
  const over = limit.value;
  const list = sql.tables.value.filter((t) => !over || !tableOver(over, t));
  const [checks, setChecks] = useState<Record<string, ConnCheck>>({});
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const urls = [...new Set(list.map((t) => t.url))];
  const key = urls.join("|");
  const running = useRef(false);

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
      const queue = [...urls];
      const work = async () => {
        for (let u = queue.shift(); u !== undefined && !stop; u = queue.shift()) {
          const started = performance.now();
          let c: ConnCheck;
          try {
            c = checked(await esri(u, {}), performance.now() - started, Date.now());
          } catch (e) {
            c = { ms: null, edited: null, error: (e as Error).message || "応答なし", at: Date.now() };
          }
          if (!stop) setChecks((x) => ({ ...x, [u]: c }));
        }
      };
      await Promise.all(Array.from({ length: Math.min(MOST_AT_ONCE, urls.length) }, work));
      running.current = false;
      if (stop) return;
      setBusy(false);
      timer = window.setTimeout(once, o.every * 1000);
    };
    void once();
    return () => { stop = true; window.clearTimeout(timer); };
    // 表の一覧・間隔が変わったとき、「今すぐ確認」のとき
  }, [key, o.every, round]);

  const now = Date.now();
  const groups = connGroups(list, checks, o.slow);
  const counts = connCounts(list.map((t) => connState(checks[t.url], o.slow)));
  if (!list.length) return <Note className="m-auto">設定ファイルに表なし</Note>;
  return (
    <div className="connPart flex h-full min-h-0 flex-col gap-2 text-sm">
      <div className="connCounts flex flex-wrap items-center gap-1.5">
        {(["down", "slow", "ok"] as ConnState[]).map((s) => (
          <span key={s} data-state={s} className={`rounded px-2 py-0.5 font-medium ${counts[s] ? TONE[s] : "bg-muted text-muted-foreground"} ${wall ? "text-base" : "text-xs"}`}>
            {CONN_LABEL[s]} {counts[s]}
          </span>
        ))}
        {counts.wait ? <Note>確認中 {counts.wait}</Note> : null}
        {!wall ? (
          <Button variant="outline" size="xs" className="ml-auto" disabled={busy} onClick={() => setRound(round + 1)}>{busy ? "確認中…" : "今すぐ確認"}</Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {groups.map((g) => (
          <div key={g.service} className="connService mb-2" data-state={g.state}>
            <div className="flex items-center gap-2 border-b py-0.5">
              <span className={`size-2.5 shrink-0 rounded-full ${TONE[g.state].split(" ")[0]}`} aria-hidden />
              <span className="min-w-0 overflow-hidden font-medium text-ellipsis whitespace-nowrap" title={g.service}>{g.name}</span>
              <Note className="ml-auto shrink-0">{g.host}</Note>
            </div>
            <table className="w-full text-xs">
              <tbody>
                {g.items.map(({ t, state, check }) => (
                  <tr key={t.name} className="connRow" data-state={state} title={check?.error || t.url}>
                    <td className="w-px py-0.5 pr-2 whitespace-nowrap"><span className={`rounded px-1.5 py-px ${TONE[state]}`}>{CONN_LABEL[state]}</span></td>
                    <td className="w-full max-w-0 overflow-hidden py-0.5 text-ellipsis whitespace-nowrap">{t.title || t.name}</td>
                    <td className="py-0.5 pl-1 whitespace-nowrap text-right tabular-nums text-muted-foreground">{check?.ms !== null && check?.ms !== undefined ? `${check.ms.toLocaleString("ja-JP")} ms` : ""}</td>
                    <td className="py-0.5 pl-2 whitespace-nowrap text-right text-muted-foreground" title={check?.edited ? valueText(check.edited) : "レイヤーが更新の日時を言わない"}>
                      {check?.error ? "応答なし" : check?.edited ? `更新 ${agoText(check.edited, now)}` : check ? "更新 —" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      <Note className="shrink-0 text-[11px]">レイヤーの情報だけを {o.every < 60 ? `${o.every} 秒` : `${o.every / 60} 分`}ごとに確認（{(o.slow / 1000).toLocaleString("ja-JP")} 秒以上は遅い）</Note>
    </div>
  );
}

/** 見え方: 確かめる間隔・遅いとみなす速さ。 */
export function ConnectionsFields({ opts, setOpts }: ViewFieldsProps) {
  const o = connOpts(opts);
  const set = (next: Partial<typeof o>) => {
    const v = { ...o, ...next };
    setOpts({ ...(v.every !== 60 ? { every: v.every } : {}), ...(v.slow !== 3000 ? { slow: v.slow } : {}) });
  };
  return (
    <div className="flex flex-col gap-1 py-1 text-sm">
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">確認の間隔</span>
        <NativeSelect size="sm" value={String(o.every)} aria-label="確認の間隔" onChange={(e) => set({ every: Number(e.target.value) })}>
          {CONN_EVERY.map((s) => <NativeSelectOption key={s} value={String(s)}>{s < 60 ? `${s} 秒` : `${s / 60} 分`}ごと</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">遅い</span>
        <NativeSelect size="sm" value={String(o.slow)} aria-label="遅いとみなす速さ" onChange={(e) => set({ slow: Number(e.target.value) })}>
          {CONN_SLOW.map((s) => <NativeSelectOption key={s} value={String(s)}>{s / 1000} 秒以上</NativeSelectOption>)}
        </NativeSelect>
      </div>
    </div>
  );
}
