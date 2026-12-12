// 新着画像の画面（MIKAGE から開いたときだけ。MIKAGE の「画像 ▸ 新着画像（ブラウザ）」・Ctrl+Alt+N で #feed）:
// 左に条件（保存・更新・絞り込み）、まん中にカード（古いものが上、いちばん下が新しい）、右に地図。
import { useEffect, useRef, useState } from "preact/hooks";
import { effect } from "@preact/signals";
import * as st from "./state";
import * as fm from "./feed-map";
import { thumbUrl } from "./api";
import {
  CHOSEN_KINDS, clock, conditionsText, intervalText, nextAt, timeText, type Area, type AreaChoices, type Card, type ChosenKind, type Conditions,
  type Period,
} from "./model";

const fmt = (n: number) => n.toLocaleString("ja-JP");
const val = (e: Event) => (e.target as HTMLInputElement | HTMLSelectElement).value;
const checked = (e: Event) => (e.target as HTMLInputElement).checked;

// ---- 左: 保存した条件 ------------------------------------------------------------------------------

function SavedBox() {
  const s = st.state.value!;
  const [mode, setMode] = useState<"" | "save" | "rename" | "delete">("");
  const [text, setText] = useState("");
  const [menu, setMenu] = useState(false);
  const name = st.savedName.value;
  const close = () => { setMode(""); setText(""); };
  return (
    <section class="feedBox">
      <h3>保存した条件</h3>
      <div class="row">
        <select aria-label="保存した条件" value={name} onChange={(e) => st.chooseSaved(val(e))}>
          <option value="">{s.saved.length ? "（保存していない条件）" : "（保存した条件なし）"}</option>
          {s.saved.map((x) => <option key={x.name} value={x.name} title={conditionsText(x.conditions, s.catalogs, st.areaChoices.value.labels)}>{x.name}</option>)}
        </select>
        <button type="button" onClick={() => { setMode("save"); setText(name); setMenu(false); }} title="左の条件と更新の間隔に名前を付けて保存">保存…</button>
        <span class="menuWrap">
          <button type="button" class="dots" aria-label="保存した条件の操作" disabled={!name} onClick={() => setMenu(!menu)}>⋯</button>
          {menu && name ? (
            <div class="menuList">
              <button type="button" onClick={() => { setMode("rename"); setText(name); setMenu(false); }}>名前の変更…</button>
              <button type="button" onClick={() => { setMode("delete"); setMenu(false); }}>削除…</button>
            </div>
          ) : null}
        </span>
      </div>
      {mode === "save" || mode === "rename" ? (
        <form class="inline" onSubmit={async (e) => {
          e.preventDefault();
          const ok = mode === "save" ? await st.save(text) : await st.rename(name, text);
          if (ok) close();
        }}>
          <input type="text" value={text} placeholder="条件の名前" aria-label="条件の名前" onInput={(e) => setText(val(e))} ref={(i) => i?.focus()} />
          <button type="submit" class="primary">{mode === "save" ? "保存" : "変更"}</button>
          <button type="button" onClick={close}>取消</button>
          {mode === "save" && s.saved.some((x) => x.name === text.trim()) ? <div class="note">同じ名前の条件を置き換える</div> : null}
        </form>
      ) : null}
      {mode === "delete" ? (
        <div class="inline">
          <span>「{name}」を削除する</span>
          <button type="button" class="danger" onClick={async () => { await st.remove(name); close(); }}>削除</button>
          <button type="button" onClick={close}>取消</button>
        </div>
      ) : null}
    </section>
  );
}

// ---- 左: 検索条件 ------------------------------------------------------------------------------------

function PeriodEdit({ label, value, onChange, optional }: { label: string; value: Period; onChange: (p: Period) => void; optional: boolean }) {
  return (
    <div class="fieldRow">
      <span class="lab">{label}</span>
      <select aria-label={`${label}の決め方`} value={value.kind} onChange={(e) => {
        const k = val(e);
        onChange(k === "days" ? { kind: "days", days: 7 } : k === "dates" ? { kind: "dates", from: "", to: "" } : { kind: "none" });
      }}>
        <option value="days">直近</option>
        <option value="dates">日付</option>
        {optional ? <option value="none">指定なし</option> : null}
      </select>
      {value.kind === "days" ? (
        <span class="days"><input type="number" min="1" max="3650" step="1" aria-label={`${label}の日数`} value={value.days}
          onInput={(e) => onChange({ kind: "days", days: Number(val(e)) })} /> 日</span>
      ) : null}
      {value.kind === "dates" ? (
        <span class="dates">
          <input type="text" aria-label={`${label}の始め`} placeholder="2026-12-01" value={value.from} onInput={(e) => onChange({ ...value, from: val(e) })} />
          〜
          <input type="text" aria-label={`${label}の終わり`} placeholder="2026-12-12 18:00" value={value.to} onInput={(e) => onChange({ ...value, to: val(e) })} />
        </span>
      ) : null}
    </div>
  );
}

const GEOMETRY = { polygon: "面", line: "線", point: "点" } as const;

interface ChoiceItem { id: string; name: string; label: string; title?: string }

/** 種類ごとの選べるもの（名前は条件に残す名前、label は一覧の見せ方）。 */
function choiceItems(kind: ChosenKind, ch: AreaChoices): ChoiceItem[] {
  switch (kind) {
    case "saved":
      return (ch.saved ?? []).map((a) => ({ id: a.id, name: a.name, label: a.name, title: `保存: ${a.saved || "-"}${a.parts > 1 ? `・${a.parts} か所` : ""}` }));
    case "region":
      return (ch.region ?? []).map((r) => ({ id: r.id, name: r.name, label: r.category ? `${r.name}（${r.category}）` : r.name }));
    case "interest":
      return (ch.interest ?? []).map((i) => ({ id: i.id, name: i.name, label: `${i.name}（${i.point ? "地点" : "地域"}）` }));
    case "list":
      return (ch.list ?? []).map((x) => ({ id: x.id, name: x.name, label: `${x.name}（${fmt(x.count)} 件）`, title: `公開: ${x.share}` }));
    case "layer":
      return (ch.layer ?? []).map((l) => ({
        id: l.id, name: l.name, label: `${l.name}（${GEOMETRY[l.geometry]}）`, title: l.selected ? `選択している地物 ${fmt(l.selected)} 件` : "選択している地物なし",
      }));
  }
}

/** 選べるものがないときの説明。 */
function emptyText(kind: ChosenKind, ch: AreaChoices): string {
  if (ch.pending.includes(kind)) return "MIKAGE が読んでいるところ…";
  const failure = ch.failures[kind];
  if (failure) return `取得に失敗: ${failure}`;
  return {
    saved: "保存した範囲なし（描いた範囲を「保存…」、または MIKAGE の画像カタログで保存）",
    region: `${ch.labels.region}なし（用途が「関心地域」か「両方」の地域）`,
    interest: `${ch.labels.interest}なし（MIKAGE の「${ch.labels.interest}」で作る）`,
    list: "管理番号リストなし（MIKAGE の「管理番号リスト」で作る）",
    layer: "QGIS に点・線・面のベクターレイヤーなし",
  }[kind];
}

const NOTES: Record<ChosenKind, string> = {
  saved: "MIKAGE の画像カタログと同じ保存した範囲（この PC）",
  region: "検索のたびに MIKAGE が地域の形を読む",
  interest: "地点はその点が写っている画像",
  list: "リストの地域をまとめて 1 つの範囲に（停止中・形なしの管理番号は入れない）",
  layer: "検索のたびに QGIS のレイヤーの今の地物で（選択も）",
};

function DrawnSave({ rings }: { rings: number[][][] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return <button type="button" onClick={() => { setText(`範囲 ${timeText(Date.now())}`); setOpen(true); }} title="描いた範囲に名前を付けて MIKAGE の「保存した範囲」に保存（画像カタログでも選べる）">保存…</button>;
  }
  return (
    <form class="inline" onSubmit={async (e) => {
      e.preventDefault();
      if (await st.saveDrawnArea(text, rings)) setOpen(false);
    }}>
      <input type="text" value={text} placeholder="範囲の名前" aria-label="範囲の名前" onInput={(e) => setText(val(e))} ref={(i) => i?.focus()} />
      <button type="submit" class="primary">保存</button>
      <button type="button" onClick={() => setOpen(false)}>取消</button>
      {(st.areaChoices.value.saved ?? []).some((a) => a.name === text.trim()) ? <div class="note">同じ名前の範囲を置き換える</div> : null}
    </form>
  );
}

function AreaEdit({ value }: { value: Area }) {
  const ch = st.areaChoices.value;
  const drawing = st.drawingArea.value;
  const setArea = (a: Area) => st.edit({ area: a });
  const chosen = CHOSEN_KINDS.includes(value.kind as ChosenKind) ? (value.kind as ChosenKind) : null;
  const items = chosen ? choiceItems(chosen, ch) : [];
  const chosenId = chosen ? (value as { id: string }).id : "";
  const choose = (kind: ChosenKind, id: string, more: Partial<{ selectedOnly: boolean }> = {}) => {
    const item = choiceItems(kind, ch).find((x) => x.id === id);
    const name = item?.name ?? (value as { name?: string }).name ?? "";
    setArea(kind === "layer"
      ? { kind, id, name, selectedOnly: more.selectedOnly ?? (value.kind === "layer" ? !!value.selectedOnly : false) }
      : { kind, id, name });
  };
  const offered = (kind: ChosenKind) => ch[kind] !== null || value.kind === kind;
  return (
    <div class="fieldRow">
      <span class="lab">範囲</span>
      <select aria-label="範囲" value={value.kind} onFocus={() => void st.loadAreas()} onChange={(e) => {
        const k = val(e);
        if (k === "map") setArea({ kind: "map" });
        else if (k === "drawn") setArea({ kind: "drawn", rings: value.kind === "drawn" ? value.rings : [] });
        else if ((CHOSEN_KINDS as string[]).includes(k)) choose(k as ChosenKind, choiceItems(k as ChosenKind, ch)[0]?.id ?? "");
        else setArea({ kind: "none" });
        if ((CHOSEN_KINDS as string[]).includes(k)) void st.loadAreas();
      }}>
        <option value="map">右の地図の範囲</option>
        <option value="drawn">描いた範囲</option>
        {CHOSEN_KINDS.filter(offered).map((k) => <option key={k} value={k}>{k === "layer" ? "レイヤー（QGIS）" : ch.labels[k]}</option>)}
        <option value="none">指定なし（全域）</option>
      </select>
      {value.kind === "map" ? <div class="note">「この条件で表示」を押したときの地図の範囲（更新しても同じ範囲）</div> : null}
      {value.kind === "drawn" ? (
        <span class="drawRow">
          <button type="button" class={drawing ? "on" : ""} onClick={() => {
            if (drawing) { fm.stopDraw(); st.drawingArea.value = false; return; }
            st.drawingArea.value = true;
            fm.startDraw((rings) => {
              st.drawingArea.value = false;
              if (rings) { setArea({ kind: "drawn", rings }); fm.setArea({ rings }); }
            });
          }}>{drawing ? "描くのをやめる" : "地図に描く"}</button>
          {value.rings.length && ch.saved !== null && !drawing ? <DrawnSave rings={value.rings} /> : null}
          <span class="note">{drawing ? "右の地図でクリックして頂点、ダブルクリックで終わり（Esc で取消）" : value.rings.length ? `描いた範囲（${fmt(value.rings[0].length - 1)} 点）` : "まだ描いていない"}</span>
        </span>
      ) : null}
      {chosen ? (
        <span class="chosenRow">
          <select aria-label={chosen === "layer" ? "レイヤー" : ch.labels[chosen]} value={chosenId} onFocus={() => void st.loadAreas()}
            onChange={(e) => choose(chosen, val(e))}>
            {!chosenId && !items.length ? <option value="">（なし）</option> : null}
            {chosenId && !items.some((x) => x.id === chosenId) ? <option value={chosenId}>{(value as { name?: string }).name || chosenId}（ない）</option> : null}
            {items.map((x) => <option key={x.id} value={x.id} title={x.title}>{x.label}</option>)}
          </select>
          {chosen === "layer" ? (
            <label class="check" title="QGIS でいま選択している地物だけ（検索のたびに今の選択で）">
              <input type="checkbox" checked={value.kind === "layer" && !!value.selectedOnly}
                onChange={(e) => choose("layer", chosenId, { selectedOnly: checked(e) })} /> 選択した地物だけ
            </label>
          ) : null}
          <span class="note">{items.length ? NOTES[chosen] : emptyText(chosen, ch)}</span>
        </span>
      ) : null}
    </div>
  );
}

function SensorEdit({ value }: { value: string[] }) {
  const all = [...new Set([...st.sensors.value, ...value])];
  if (!all.length) return null;
  return (
    <details class="fieldRow sensors">
      <summary><span class="lab">センサー</span> {value.length ? value.join("、") : "すべて"}</summary>
      <div class="sensorList">
        {all.map((n) => (
          <label key={n}><input type="checkbox" checked={value.includes(n)} onChange={(e) => {
            st.edit({ sensors: checked(e) ? [...value, n] : value.filter((x) => x !== n) });
          }} /> {n}</label>
        ))}
      </div>
    </details>
  );
}

function ConditionsBox() {
  const s = st.state.value!;
  const c = st.form.value;
  const entry = s.catalogs.find((x) => x.label === c.catalog) ?? s.catalogs[0];
  const roles = entry?.roles ?? {};
  const num = (v: string): number | undefined => (v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
  return (
    <section class="feedBox">
      <h3>検索条件</h3>
      <div class="fieldRow">
        <span class="lab">カタログ</span>
        <select aria-label="カタログ" value={c.catalog} onChange={(e) => { st.edit({ catalog: val(e), sensors: [] }); void st.loadSensors(val(e)); }}>
          {s.catalogs.map((x) => <option key={x.label} value={x.label}>{x.label}</option>)}
        </select>
      </div>
      <AreaEdit value={c.area} />
      {roles.acquired ? <PeriodEdit label={roles.acquired} value={c.acquired} optional onChange={(p) => st.edit({ acquired: p })} /> : null}
      {roles.registered ? <PeriodEdit label={roles.registered} value={c.registered} optional onChange={(p) => st.edit({ registered: p })} /> : null}
      {roles.sensor ? <SensorEdit value={c.sensors} /> : null}
      {roles.angle ? (
        <div class="fieldRow">
          <span class="lab">{roles.angle}</span>
          <span><input type="number" min="0" max="90" step="1" aria-label={`${roles.angle}の上限`} value={c.maxAngle ?? ""}
            onInput={(e) => st.edit({ maxAngle: num(val(e)) })} /> ° まで</span>
        </div>
      ) : null}
      {roles.azimuth ? (
        <div class="fieldRow">
          <span class="lab">{roles.azimuth}</span>
          <span>
            <input type="number" min="0" max="360" aria-label={`${roles.azimuth}の始め`} value={c.azimuthFrom ?? ""} onInput={(e) => st.edit({ azimuthFrom: num(val(e)) })} />
            〜
            <input type="number" min="0" max="360" aria-label={`${roles.azimuth}の終わり`} value={c.azimuthTo ?? ""} onInput={(e) => st.edit({ azimuthTo: num(val(e)) })} /> °
          </span>
        </div>
      ) : null}
      {entry && entry.keyword.length ? (
        <div class="fieldRow">
          <span class="lab">フリーワード</span>
          <input type="search" aria-label="フリーワード" value={c.keyword} placeholder={entry.keyword.join("・") + " に部分一致"}
            onInput={(e) => st.edit({ keyword: val(e) })}
            onKeyDown={(e) => { if (e.key === "Enter") void st.showConditions(fm.viewBox()); }} />
        </div>
      ) : null}
      <div class="bar">
        <button type="button" class="primary" onClick={() => void st.showConditions(fm.viewBox())}>この条件で表示</button>
        <button type="button" onClick={() => st.edit({ ...clearOf(c) })}>条件を消去</button>
      </div>
    </section>
  );
}

function clearOf(c: Conditions): Conditions {
  return { catalog: c.catalog, area: { kind: "none" }, acquired: { kind: "days", days: 7 }, registered: { kind: "none" }, sensors: [], keyword: "" };
}

// ---- 左: 更新・絞り込み --------------------------------------------------------------------------------

function UpdateBox() {
  const s = st.state.value!;
  const last = st.lastAt.value;
  const next = nextAt(last, st.interval.value);
  return (
    <section class="feedBox">
      <h3>更新</h3>
      <div class="row">
        <select aria-label="更新の間隔" value={String(st.interval.value)} onChange={(e) => st.setInterval_(Number(val(e)))}>
          {s.intervals.map((m) => <option key={m} value={String(m)}>{intervalText(m)}</option>)}
        </select>
        <button type="button" disabled={st.busy.value || !st.shown.value} onClick={() => void st.search(false)}>今すぐ更新</button>
      </div>
      <div class="note" aria-live="polite">
        {st.busy.value ? "検索しています…" : last ? `前の更新 ${clock(last)}${next ? `・次 ${clock(next)}` : "・自動の更新は止めている"}` : ""}
      </div>
      <div class="note">このページを開いている間だけ、同じ条件で検索し直す</div>
    </section>
  );
}

function FilterBox() {
  const s = st.state.value!;
  const f = st.filters.value;
  const cardSensors = [...new Set(st.cards.value.map((c) => c.sensor).filter(Boolean))].sort();
  return (
    <section class="feedBox">
      <h3>絞り込み</h3>
      <label class="check"><input type="checkbox" checked={st.choices.value.unreadOnly} onChange={(e) => void st.setChoice("unreadOnly", checked(e))} /> 未読のみ</label>
      {s.observations ? (
        <div class="fieldRow">
          <span class="lab">観測記録</span>
          <select aria-label="観測記録で絞る" value={f.records} onChange={(e) => st.setFilters({ records: val(e) as "all" | "none" | "some" })}>
            <option value="all">すべて</option>
            <option value="none">まだない</option>
            <option value="some">ある</option>
          </select>
        </div>
      ) : null}
      {cardSensors.length > 1 || f.sensor ? (
        <div class="fieldRow">
          <span class="lab">センサー</span>
          <select aria-label="センサーで絞る" value={f.sensor} onChange={(e) => st.setFilters({ sensor: val(e) })}>
            <option value="">すべて</option>
            {[...new Set([...cardSensors, ...(f.sensor ? [f.sensor] : [])])].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      ) : null}
      <div class="fieldRow">
        <span class="lab">写っている地物</span>
        <input type="search" aria-label="写っている地物の名前" placeholder="名前の一部" value={f.feature}
          onInput={(e) => { st.setFilters({ feature: val(e) }); if (val(e).trim()) st.wantAll(); }} />
      </div>
    </section>
  );
}

// ---- まん中: カード -----------------------------------------------------------------------------------

/** フットプリントの形（サムネイルがないとき・読めないとき）。 */
function Shape({ rings, note }: { rings: number[][][] | null; note?: string }) {
  if (!rings || !rings.length) return <div class="thumb empty">{note || "形なし"}</div>;
  const pts = rings.flat();
  const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const k = Math.cos((lat * Math.PI) / 180) || 1;
  const xs = pts.map((p) => p[0] * k), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = 270, h = 200, pad = 16;
  const sc = Math.min((w - 2 * pad) / (x1 - x0 || 1e-9), (h - 2 * pad) / (y1 - y0 || 1e-9));
  const ox = (w - (x1 - x0) * sc) / 2, oy = (h - (y1 - y0) * sc) / 2;
  const d = rings.map((r) => "M" + r.map((p) => `${(ox + (p[0] * k - x0) * sc).toFixed(1)},${(h - oy - (p[1] - y0) * sc).toFixed(1)}`).join("L") + "Z").join("");
  return (
    <div class="thumb shape">
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true"><path d={d} /></svg>
      {note ? <span class="thumbNote">{note}</span> : null}
    </div>
  );
}

function Thumb({ card }: { card: Card }) {
  const [failed, setFailed] = useState(false);
  if (!card.thumb) return <Shape rings={card.footprint} />;
  if (failed) return <Shape rings={card.footprint} note="サムネイルを取得できず" />;
  return <div class="thumb"><img src={thumbUrl(card.key)} alt={`${card.id} のサムネイル`} loading="lazy" width={270} height={200} onError={() => setFailed(true)} /></div>;
}

function Files({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  if (!card.files) return null;
  const off = st.unchecked.value.get(card.key);
  return (
    <div class="col files">
      <h4>画像ファイル</h4>
      {!d ? <div class="note">調べています…</div> : !d.files ? null : d.files.problem ? <div class="bad">{d.files.problem}</div> : (
        <ul>
          {d.files.names.map((n, i) => (
            <li key={i}><label title={n}><input type="checkbox" checked={!off?.has(i)} onChange={(e) => st.toggleFile(card.key, i, checked(e))} /> {n.split(/[\\/]/).pop()}</label></li>
          ))}
          {d.files.more ? <li class="note">（ほかにもある）</li> : null}
        </ul>
      )}
    </div>
  );
}

function Features({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  if (!card.details) return null;
  if (!d) return <div class="col features"><div class="note">写っている地物を調べています…</div></div>;
  return (
    <div class="col features">
      {d.sections.map((s, i) => (
        <div class="sect" key={i}>
          <h4>{s.heading}</h4>
          <ul>{s.lines.map((l, j) => <li key={j} class={l.color ? "colored" : ""} style={l.color ? { background: l.color, color: textOn(l.color) } : undefined}>{l.text}</li>)}</ul>
        </div>
      ))}
      {!d.sections.length ? <div class="note">写っている地物なし</div> : null}
    </div>
  );
}

/** 背景の色の上の文字（黒か白）。 */
function textOn(color: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  if (!m) return "inherit";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111" : "#fff";
}

function CardView({ card, observe }: { card: Card; observe: (el: Element | null) => void }) {
  const s = st.state.value!;
  const entry = s.catalogs.find((x) => x.label === card.catalog);
  const withoutFiles = entry ? !entry.files : !card.files;
  const on = st.current.value === card.key;
  return (
    <article class={`card${card.read ? "" : " unread"}${on ? " current" : ""}`} data-key={card.key} ref={observe}
      onMouseEnter={() => { st.current.value = card.key; fm.highlight(card.key); }}>
      <header>
        {card.read ? null : <span class="dot" title="未読" aria-label="未読" />}
        <b class="id">{card.id}</b>
        <span class="when">{timeText(card.acquired)}</span>
        {card.arrived !== null ? <span class="new">新着 {clock(card.arrived)}</span> : null}
        {card.records !== null ? <span class={`recs${card.records ? " some" : ""}`}>{card.records ? `観測記録 ${fmt(card.records)} 件` : "観測記録なし"}</span> : null}
        <span class="actions">
        {withoutFiles
          ? <button type="button" class="primary" onClick={() => void st.command("record", card)} title="観測記録の画像一覧に入れる（画像 ID・撮像日時・範囲はカタログから）">ファイルなしで記録</button>
          : <button type="button" class="primary" onClick={() => void st.command("open", card)} title="チェックした画像ファイルを MIKAGE（QGIS）で開いて、その画像へ移動">MIKAGE で開く</button>}
        <button type="button" onClick={() => void st.command("map", card)} title="QGIS の地図をこの画像の範囲へ移動して点滅">MIKAGE の地図に表示</button>
        <button type="button" disabled={card.read} onClick={() => void st.markRead([card.key])}>既読</button>
        </span>
      </header>
      <div class="body">
        <Thumb card={card} />
        <div class="col attrs">
          <table>
            <tbody>
              {card.rows.map(([k, v], i) => <tr key={i}><th>{k}</th><td>{v}</td></tr>)}
            </tbody>
          </table>
        </div>
        <Files card={card} />
        <Features card={card} />
      </div>
    </article>
  );
}

function CardList() {
  const list = useRef<HTMLDivElement>(null);
  const io = useRef<IntersectionObserver | null>(null);
  const placed = useRef<string>("");
  const v = st.visible.value;
  if (!io.current && typeof IntersectionObserver !== "undefined") {
    io.current = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const key = (e.target as HTMLElement).dataset.key!;
        const card = st.cards.value.find((c) => c.key === key);
        if (!card) continue;
        if (card.details) st.want(key);
        if (card.arrived !== null) st.sawArrival(key);
      }
    }, { root: null, rootMargin: "200px 0px" });
  }
  const observe = (el: Element | null) => { if (el) io.current?.observe(el); };
  // 条件を変えて並べ直したら: いちばん古い未読（なければいちばん下）を出す
  useEffect(() => {
    const at = st.lastAt.value;
    const first = st.shown.value;
    const mark = JSON.stringify(first);
    if (!at || !list.current || placed.current === mark) return;
    placed.current = mark;
    const target = v.cards.find((c) => !c.read) ?? v.cards[v.cards.length - 1];
    const el = target && list.current.querySelector(`[data-key="${CSS.escape(target.key)}"]`);
    if (el) (el as HTMLElement).scrollIntoView({ block: v.cards.find((c) => !c.read) ? "start" : "end" });
  });
  const arrivals = st.unseenArrivals.value;
  return (
    <div class="cardScroll" ref={list}>
      {v.cards.map((c) => <CardView key={c.key} card={c} observe={observe} />)}
      {!v.cards.length && !st.busy.value ? (
        <div class="emptyList">{st.cards.value.length ? "絞り込みに合う画像なし" : st.lastAt.value ? "条件に合う画像なし" : ""}</div>
      ) : null}
      {v.pending ? <div class="note pad">写っている地物を調べています（あと {fmt(v.pending)} 件）</div> : null}
      {arrivals.length ? (
        <button type="button" class="newBelow primary" onClick={() => {
          const el = list.current?.querySelector(`[data-key="${CSS.escape(arrivals[0].key)}"]`);
          (el as HTMLElement | null)?.scrollIntoView({ block: "start", behavior: "smooth" });
        }}>↓ 新着 {fmt(arrivals.length)} 件</button>
      ) : null}
    </div>
  );
}

function TopBar() {
  const cards = st.cards.value;
  const v = st.visible.value;
  const s = st.state.value!;
  const c = st.shown.value;
  const filtered = v.cards.length !== cards.length;
  return (
    <div class="feedTop">
      <div class="counts">
        <b>{fmt(cards.length)} 件</b>・未読 {fmt(st.unread.value)} 件{filtered ? `（絞り込み ${fmt(v.cards.length)} 件）` : ""}
        {c ? (() => {
          const text = `${st.savedName.value ? `「${st.savedName.value}」 ` : ""}${conditionsText(c, s.catalogs, st.areaChoices.value.labels)}`;
          return <span class="cond" title={`カードを出している条件: ${text}`}>{text}</span>;
        })() : null}
      </div>
      <label class="check" title="「MIKAGE で開く」のたびに、前にこの画面から開いた画像を閉じる">
        <input type="checkbox" checked={st.choices.value.closePrevious} onChange={(e) => void st.setChoice("closePrevious", checked(e))} /> 前の画像を閉じる
      </label>
      <label class="check" title="新着があったらブラウザの通知で知らせる（このページを開いている間）">
        <input type="checkbox" checked={st.choices.value.notify} onChange={(e) => void st.setChoice("notify", checked(e))} /> 通知を受け取る
      </label>
      <button type="button" disabled={!st.unread.value} onClick={() => void st.markAllRead()}>すべて既読</button>
    </div>
  );
}

// ---- 全体 -----------------------------------------------------------------------------------------

let started = false;

export function FeedView() {
  const mapEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fm.mountFeedMap(mapEl.current!, (key) => {
      st.current.value = key;
      fm.highlight(key);
      const el = document.querySelector(`#feedView [data-key="${CSS.escape(key)}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      el?.classList.add("flash");
      setTimeout(() => el?.classList.remove("flash"), 1200);
    });
    const stop = effect(() => {
      fm.setFootprints(st.visible.value.cards);
      fm.highlight(st.current.peek());
    });
    const title = effect(() => { void st.unread.value; void st.active.value; st.updateTitle(); });
    if (!started) { started = true; void st.start(); }
    return () => { stop(); title(); };
  }, []);
  const s = st.state.value;
  const why = st.problem.value;
  return (
    <div class="feedLayout">
      <aside class="feedSide">
        {s && !why ? (
          <>
            <SavedBox />
            <ConditionsBox />
            <UpdateBox />
            <FilterBox />
          </>
        ) : null}
      </aside>
      <section class="feedMain">
        {why ? <div class="box warn">{why}</div> : s ? (
          <>
            <TopBar />
            {st.error.value ? <div class="box warn">{st.error.value}</div> : null}
            {st.notes.value.map((n, i) => <div class="box info" key={i}>{n}</div>)}
            <CardList />
          </>
        ) : <div class="note pad">MIKAGE に聞いています…</div>}
      </section>
      <div class="feedMapBox">
        <div class="feedMap" ref={mapEl} />
        <div class="note mapNote"><span class="dash" /> 検索の範囲　<span class="foot" /> 画像の範囲（クリックでカードへ）</div>
      </div>
    </div>
  );
}
