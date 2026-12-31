// 表示の部品「MIKAGE と連動」の本体（決まりは follow.ts）。パネルを出している間、MIKAGE に QGIS の今を聞き続け
// （変わるまで MIKAGE が待つ長い問い。ページが裏にある間は聞かない）、変わったら選択と地図の範囲を合わせる。
import { useEffect, useRef, useState } from "react";
import { Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import * as sql from "../../ui/sql/state";
import * as st from "../state";
import { type FollowNow, type FollowPick, followDatas, followExtent, followOpts, followPick, samePick } from "../follow";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";

/** MIKAGE が変わるのを待つ長さ（秒）。 */
const WAIT = 20;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

export function FollowView({ p, opts, call }: ViewProps) {
  const o = followOpts(opts);
  const [now, setNow] = useState<FollowNow | null>(null);
  const [error, setError] = useState("");
  const [paused, setPaused] = useState(false);
  const ask = useRef(call);
  ask.current = call;
  useEffect(() => {
    if (paused) return;
    let stop = false;
    let key = "";
    void (async () => {
      while (!stop) {
        if (document.hidden) {
          await sleep(1000);
          continue;
        }
        try {
          const v = await ask.current<FollowNow>("now", undefined, key ? { key, wait: WAIT } : {});
          if (stop) return;
          setError("");
          if (v.key !== key) {
            key = v.key;
            setNow(v);
          }
        } catch (e) {
          if (stop) return;
          setError((e as Error).message);
          await sleep(5000);
        }
      }
    })();
    return () => { stop = true; };
  }, [paused]);

  // 合わせる: 変わったときだけ（同じものを選び直さない。手で外した選択は、MIKAGE が変わるまでそのまま）
  const applied = useRef<FollowPick | null | undefined>(undefined);
  const fitted = useRef("");
  const defs = st.layout.value.data;
  const tables = sql.tables.value;
  const loaded = st.dataResults.value;
  useEffect(() => {
    if (!now || paused) return;
    const want = followPick(now, followDatas(defs, tables, st.dataColumns, p.data), o);
    if (applied.current === undefined || !samePick(want, applied.current)) {
      applied.current = want;
      if (want) st.selectExactly({ ...p, data: want.data }, want.column, want.keys, want.label);
      else if (st.selections.peek().some((x) => x.panel === p.id)) st.clearSelection(p.id);
    }
    const box = o.map && now.extent ? JSON.stringify(now.extent) : "";
    if (box && box !== fitted.current) followExtent.value = { box: now.extent!, at: Date.now() };
    fitted.current = box;
  }, [now, paused, defs, tables, loaded, o.records, o.image, o.map, p]);

  const lines: string[] = [];
  if (now) {
    lines.push(now.image ? `画像: ${now.image.name || now.image.id}${now.image.satellite ? `（${now.image.satellite}）` : ""}` : "画像: なし（観測記録で開いていない）");
    lines.push(now.records.length ? `選択した記録: ${now.records.length.toLocaleString("ja-JP")} 件` : "選択した記録: なし");
    lines.push(now.extent ? `地図: ${now.extent.map((v) => v.toFixed(3)).join(", ")}` : "地図: なし");
  }
  const what = [o.records ? "記録" : "", o.image ? "画像" : "", o.map ? "地図" : ""].filter(Boolean).join("・") || "なし";
  return (
    <div className="followPart flex h-full flex-col gap-1.5 text-sm">
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {!now && !error ? <Note>MIKAGE に QGIS の現在の状態を問い合わせ中…</Note> : null}
      {now ? (
        <ul className="followNow min-w-0 space-y-0.5">
          {lines.map((l) => <li key={l} className="overflow-hidden text-ellipsis whitespace-nowrap" title={l}>{l}</li>)}
        </ul>
      ) : null}
      <div className="mt-auto flex items-center gap-2">
        <Button id={`follow-${p.id}`} variant={paused ? "default" : "outline"} size="xs" onClick={() => setPaused(!paused)}>
          {paused ? "連動を再開" : "連動を停止"}
        </Button>
        <Note className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{paused ? "停止中は連動なし" : `連動の対象: ${what}`}</Note>
      </div>
    </div>
  );
}

/** 見え方: 合わせるもの（記録・画像・地図）。 */
export function FollowFields({ opts, setOpts }: ViewFieldsProps) {
  const o = followOpts(opts);
  const items: [keyof typeof o, string][] = [
    ["records", "観測記録で選択した記録を選択（観測記録のデータ）"], ["image", "開いた画像を選択（画像カタログ・画像 ID の列のデータ）"], ["map", "地図のパネルを QGIS の地図の範囲へ移動"],
  ];
  return (
    <div className="flex flex-col gap-1 py-1 text-sm">
      {items.map(([k, label]) => (
        <Label key={k} className="flex items-center gap-2 font-normal">
          <Checkbox checked={o[k]} aria-label={label} onCheckedChange={(v) => {
            const next = { ...o, [k]: v === true };
            // 既定（すべて合わせる）と違うものだけ残す
            setOpts(Object.fromEntries(Object.entries(next).filter(([, on]) => !on)));
          }} />
          {label}
        </Label>
      ))}
    </div>
  );
}
