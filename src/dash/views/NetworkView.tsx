// 表示の部品「ネットワーク図」: データの列の値を点、同じ行の値どうしを線にした図（個体と画像・依頼と衛星など）。
// 点・線を押すと、その行を選んでほかのパネルを絞る（Ctrl・Shift で足す。もう一度押すと外す。何もないところを押すと解除）。
// ほかのパネルの選択: 「絞る」は絞った行で作り直し（前の点の位置はそのまま）、「強調する」は印の付いた行の点・線を濃く。
// ドラッグで動かす・ホイールで拡大・点をつかんで動かす。配置の計算はパネルごとのワーカー（network-layout.ts）。
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Bar, Note } from "@/components/app";
import { cssColor } from "../../map/colors";
import { localPoint, scaleOf, sharpness, useLook } from "../../core/look";
import * as st from "../state";
import type { Panel } from "../model";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import {
  MAX_COLS, type Net, type NetOpts, buildNet, edgeWidth, guessCols, layoutLinks, netCols, netKey, netOpts, nodeLabel, nodeRadius, touched,
} from "./network-core";
import { NetLayout } from "./network-layout";
import { Choose, Num, Row, Words, columnOptions, useChoose, waitData } from "./common";

type Answer = NonNullable<st.PanelResult["answer"]>;

const fmt = (n: number) => n.toLocaleString("ja-JP");
const short = (t: string, n = 18) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
/** 列の色（--s1〜）。 */
const colColor = (k: number) => `var(--s${(k % 8) + 1})`;

export function NetworkBody(props: ViewProps) {
  const wait = waitData(props.p, props.r, "ネットワーク図");
  if (wait) return <div className="flex h-full">{wait}</div>;
  return <NetRun {...props} a={props.r!.answer!} />;
}

function NetRun({ p, r, opts: raw, a }: ViewProps & { a: Answer }) {
  const o = useMemo(() => netOpts(raw), [raw]);
  const rows = a.rows as unknown[][];
  const cols = useMemo(() => netCols(o, a.columns, rows), [a, o]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = useMemo(() => netKey(a.columns, rows, cols, o), [a, cols, o]); // eslint-disable-line react-hooks/exhaustive-deps
  // 同じ中身なら同じ点と線（連動で答えが作り直されても、配置を続ける）
  const net = useMemo(() => buildNet(a.columns, rows, cols, o), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const hl = useMemo(() => touched(net, r?.marked), [net, r?.marked]);
  const { active, choose } = useChoose(p, r);
  if (cols.length < 2) return <div className="m-auto p-2"><Note>点にする列を 2 つ選択（「編集…」の表示方法。値の種類が適度な文字の列）</Note></div>;
  const counts = cols.map((_c, k) => net.nodes.filter((n) => n.col === k).length);
  return (
    <div className="netView flex h-full min-h-0 flex-col gap-1" data-nodes={net.nodes.length} data-edges={net.edges.length} data-marked={hl ? hl.nodes.reduce((s, x) => s + x, 0) : 0}>
      <Bar className="shrink-0 flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {o.same ? <span className="flex items-center gap-1"><i className="inline-block size-2.5 rounded-full" style={{ background: colColor(0) }} />{cols.join("・")}</span>
          : cols.map((c, k) => (
            <span key={c} className="netLegend flex items-center gap-1"><i className="inline-block size-2.5 rounded-full" style={{ background: colColor(k) }} />{c}（{fmt(counts[k])}）</span>
          ))}
        <span className="netCount text-muted-foreground">点 {fmt(net.nodes.length)}・線 {fmt(net.edges.length)}</span>
        {net.cut ? <span className="text-muted-foreground">（行の多い {fmt(net.nodes.length)} 点のみ。省略した点 {fmt(net.cut)}）</span> : null}
      </Bar>
      {net.nodes.length ? (
        <NetCanvas p={p} net={net} netKey={key} o={o} hl={hl} active={active}
          onPick={(hit, add) => {
            if (!hit) {
              if (!add && st.selections.peek().some((x) => x.panel === p.id)) st.clearSelection(p.id);
              return;
            }
            if (hit.node !== undefined) {
              const n = net.nodes[hit.node];
              choose(`n:${n.id}`, n.rows, nodeLabel(net, n, o.same), add);
            } else if (hit.edge !== undefined) {
              const e = net.edges[hit.edge];
              const A = net.nodes[e.a], B = net.nodes[e.b];
              choose(`e:${A.id}\u0002${B.id}`, e.rows, `${A.value} と ${B.value}`, add);
            }
          }} />
      ) : <div className="m-auto p-2"><Note>点にする値なし（選択した列が空）</Note></div>}
    </div>
  );
}

interface Hit { node?: number; edge?: number }

/** 見る位置（画面 = 図 × k + t）。 */
interface View { k: number; tx: number; ty: number }

function NetCanvas({ p, net, netKey: key, o, hl, active, onPick }: {
  p: Panel; net: Net; netKey: string; o: NetOpts; hl: ReturnType<typeof touched>; active: string | null; onPick: (hit: Hit | null, add: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const lay = useRef<NetLayout | null>(null);
  /** 点の位置（点の ID → 位置。作り直しても前の位置から）。 */
  const pos = useRef(new Map<string, [number, number]>());
  const view = useRef<View>({ k: 1, tx: 0, ty: 0 });
  /** 全体を見せ続ける（拡大・移動するまで）。 */
  const fit = useRef(true);
  const hover = useRef<Hit | null>(null);
  const [running, setRunning] = useState(false);
  // 描くのに使う今の値（描く関数は 1 つ）
  const now = useRef({ net, o, hl, active });
  now.current = { net, o, hl, active };
  const frame = useRef(0);
  const draw = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      paint();
    });
  };

  useEffect(() => () => {
    lay.current?.dispose();
    if (frame.current) cancelAnimationFrame(frame.current);
  }, []);

  // 点と線が変わったら配置をし直す（前の位置から。新しい点は置いてある隣の点のそばに）
  useEffect(() => {
    const n = net.nodes.length;
    const x = new Float64Array(n).fill(NaN), y = new Float64Array(n).fill(NaN), w = new Float64Array(n);
    const nb: number[][] = net.nodes.map(() => []);
    for (const e of net.edges) { nb[e.a].push(e.b); nb[e.b].push(e.a); }
    net.nodes.forEach((v, i) => {
      w[i] = 30 + nodeRadius(v) * 4;
      const q = pos.current.get(v.id);
      if (q) { x[i] = q[0]; y[i] = q[1]; }
    });
    const spread = 20 * Math.sqrt(n + 1);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < n; i++) {
        if (!Number.isNaN(x[i])) continue;
        const near = nb[i].find((j) => !Number.isNaN(x[j]));
        const a = Math.random() * Math.PI * 2;
        if (near !== undefined) {
          const d = 20 + Math.random() * 30;
          x[i] = x[near] + Math.cos(a) * d; y[i] = y[near] + Math.sin(a) * d;
        } else if (round === 2) {
          const d = Math.sqrt(Math.random()) * spread;
          x[i] = Math.cos(a) * d; y[i] = Math.sin(a) * d;
        }
      }
    }
    const fresh = net.nodes.filter((v) => !pos.current.has(v.id)).length;
    const alpha = !pos.current.size ? 1 : fresh ? Math.max(0.3, Math.min(1, fresh / Math.max(1, n))) : 0.15;
    lay.current ??= new NetLayout();
    const l = lay.current;
    l.onPos = () => {
      const { net: cur } = now.current;
      for (let i = 0; i < cur.nodes.length && i < l.x.length; i++) pos.current.set(cur.nodes[i].id, [l.x[i], l.y[i]]);
      setRunning(l.running);
      draw();
    };
    l.start(x, y, w, layoutLinks(net), alpha);
    setRunning(l.running);
    draw();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // パネルの色・文字の大きさが変わったときも描き直す
  const look = useLook();
  useEffect(() => { draw(); }, [hl, active, o.labels, look.key, look.scale]); // eslint-disable-line react-hooks/exhaustive-deps

  // 大きさ
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(el);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toScreen = (x: number, y: number): [number, number] => [x * view.current.k + view.current.tx, y * view.current.k + view.current.ty];
  const toWorld = (sx: number, sy: number): [number, number] => [(sx - view.current.tx) / view.current.k, (sy - view.current.ty) / view.current.k];

  /** 全体が入る見る位置。 */
  const fitView = (wpx: number, hpx: number) => {
    const l = lay.current;
    if (!l || !l.x.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const ns = now.current.net.nodes;
    for (let i = 0; i < l.x.length; i++) {
      const r = ns[i] ? nodeRadius(ns[i]) : 4;
      if (!Number.isFinite(l.x[i])) continue;
      x0 = Math.min(x0, l.x[i] - r); x1 = Math.max(x1, l.x[i] + r);
      y0 = Math.min(y0, l.y[i] - r); y1 = Math.max(y1, l.y[i] + r);
    }
    if (!Number.isFinite(x0)) return;
    const pad = 24;
    const k = Math.min(4, Math.max(0.02, Math.min((wpx - pad * 2) / Math.max(1, x1 - x0), (hpx - pad * 2) / Math.max(1, y1 - y0))));
    view.current = { k, tx: wpx / 2 - ((x0 + x1) / 2) * k, ty: hpx / 2 - ((y0 + y1) / 2) * k };
  };

  function paint() {
    const c = canvas.current, el = box.current, l = lay.current;
    if (!c || !el || !l) return;
    const wpx = el.clientWidth, hpx = el.clientHeight;
    if (!wpx || !hpx) return;
    const dpr = (window.devicePixelRatio || 1) * sharpness(scaleOf(el));
    if (c.width !== Math.round(wpx * dpr) || c.height !== Math.round(hpx * dpr)) {
      c.width = Math.round(wpx * dpr);
      c.height = Math.round(hpx * dpr);
      c.style.width = `${wpx}px`;
      c.style.height = `${hpx}px`;
    }
    if (fit.current) fitView(wpx, hpx);
    const g = c.getContext("2d");
    if (!g) return;
    const { net: cur, o: oo, hl: mark, active: act } = now.current;
    const { k, tx, ty } = view.current;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, wpx, hpx);
    const colors = Array.from({ length: MAX_COLS }, (_x, i) => cssColor(`--s${i + 1}`, el));
    const fg = cssColor("--foreground", el), muted = cssColor("--muted-foreground", el), surface = cssColor("--surface", el);
    const X = (i: number) => l.x[i] * k + tx, Y = (i: number) => l.y[i] * k + ty;
    const n = Math.min(cur.nodes.length, l.x.length);
    const hov = hover.current;
    // 線
    g.lineCap = "round";
    for (let pass = 0; pass < 2; pass++) {
      cur.edges.forEach((e, i) => {
        if (e.a >= n || e.b >= n) return;
        const on = mark ? mark.edges[i] === 1 : false;
        if ((pass === 1) !== on) return;
        g.globalAlpha = mark ? (on ? 0.8 : 0.07) : 0.35;
        g.strokeStyle = on ? fg : muted;
        g.lineWidth = Math.max(0.5, edgeWidth(e) * Math.min(1.5, Math.sqrt(k)));
        g.beginPath();
        g.moveTo(X(e.a), Y(e.a));
        g.lineTo(X(e.b), Y(e.b));
        g.stroke();
      });
    }
    if (hov?.edge !== undefined && cur.edges[hov.edge]) {
      const e = cur.edges[hov.edge];
      g.globalAlpha = 1;
      g.strokeStyle = fg;
      g.lineWidth = Math.max(2, edgeWidth(e) + 1);
      g.beginPath();
      g.moveTo(X(e.a), Y(e.a));
      g.lineTo(X(e.b), Y(e.b));
      g.stroke();
    }
    // 点（強調する点は後に）
    const rk = Math.max(0.5, Math.min(2, Math.sqrt(k)));
    const order = mark ? [...cur.nodes.keys()].sort((i, j) => mark.nodes[i] - mark.nodes[j]) : [...cur.nodes.keys()];
    for (const i of order) {
      if (i >= n) continue;
      const v = cur.nodes[i];
      const on = mark ? mark.nodes[i] === 1 : true;
      g.globalAlpha = on ? 1 : 0.18;
      g.fillStyle = colors[v.col % colors.length];
      g.beginPath();
      g.arc(X(i), Y(i), nodeRadius(v) * rk, 0, Math.PI * 2);
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = surface;
      g.stroke();
      const picked = act === `n:${v.id}`;
      if (picked || hov?.node === i) {
        g.globalAlpha = 1;
        g.lineWidth = 2.5;
        g.strokeStyle = fg;
        g.beginPath();
        g.arc(X(i), Y(i), nodeRadius(v) * rk + 3, 0, Math.PI * 2);
        g.stroke();
      }
    }
    // 名前
    if (oo.labels !== "none") {
      const big = new Set<number>();
      if (oo.labels === "auto") {
        // 行の多い点（いちばん多い点の 1/4 以上）を 30 まで。強調した点は 12 までなら
        let most = 0;
        for (const v of cur.nodes) most = Math.max(most, v.rows.length);
        const top = [...cur.nodes.keys()].filter((i) => cur.nodes[i].rows.length >= Math.max(2, most / 4)).sort((i, j) => cur.nodes[j].rows.length - cur.nodes[i].rows.length).slice(0, 30);
        for (const i of top) big.add(i);
        if (mark) {
          const lit = [...cur.nodes.keys()].filter((i) => mark.nodes[i]);
          if (lit.length <= 12) for (const i of lit) big.add(i);
        }
      }
      g.font = "11px system-ui, sans-serif";
      g.textBaseline = "middle";
      g.lineJoin = "round";
      for (let i = 0; i < n; i++) {
        const v = cur.nodes[i];
        const r = nodeRadius(v) * rk;
        const show = oo.labels === "all" || big.has(i) || r >= 12 || (k >= 1.6 && n <= 400) || hov?.node === i || act === `n:${v.id}`;
        if (!show) continue;
        const sx = X(i) + r + 3, sy = Y(i);
        if (sx < -50 || sx > wpx + 10 || sy < -10 || sy > hpx + 10) continue;
        const on = mark ? mark.nodes[i] === 1 : true;
        g.globalAlpha = on ? 1 : 0.3;
        const t = short(v.value);
        g.lineWidth = 3;
        g.strokeStyle = surface;
        g.strokeText(t, sx, sy);
        g.fillStyle = fg;
        g.fillText(t, sx, sy);
      }
    }
    g.globalAlpha = 1;
  }

  /** 画面の位置の点・線（点を先に）。 */
  const hitAt = (sx: number, sy: number): Hit | null => {
    const l = lay.current;
    if (!l) return null;
    const { net: cur } = now.current;
    const { k, tx, ty } = view.current;
    const rk = Math.max(0.5, Math.min(2, Math.sqrt(k)));
    let best = -1, bd = Infinity;
    for (let i = 0; i < cur.nodes.length && i < l.x.length; i++) {
      const dx = l.x[i] * k + tx - sx, dy = l.y[i] * k + ty - sy;
      const d = Math.hypot(dx, dy);
      if (d <= nodeRadius(cur.nodes[i]) * rk + 3 && d < bd) { bd = d; best = i; }
    }
    if (best >= 0) return { node: best };
    let be = -1, ed = 4;
    cur.edges.forEach((e, i) => {
      if (e.a >= l.x.length || e.b >= l.x.length) return;
      const ax = l.x[e.a] * k + tx, ay = l.y[e.a] * k + ty, bx = l.x[e.b] * k + tx, by = l.y[e.b] * k + ty;
      const vx = bx - ax, vy = by - ay;
      const len2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((sx - ax) * vx + (sy - ay) * vy) / len2));
      const d = Math.hypot(ax + vx * t - sx, ay + vy * t - sy);
      if (d < ed) { ed = d; be = i; }
    });
    return be >= 0 ? { edge: be } : null;
  };

  const tipText = (h: Hit | null): string => {
    const { net: cur, o: oo } = now.current;
    if (h?.node !== undefined) {
      const v = cur.nodes[h.node];
      return `${nodeLabel(cur, v, oo.same)}\n行 ${fmt(v.rows.length)}・線 ${fmt(v.degree)}`;
    }
    if (h?.edge !== undefined) {
      const e = cur.edges[h.edge];
      return `${cur.nodes[e.a].value} と ${cur.nodes[e.b].value}\n行 ${fmt(e.rows.length)}`;
    }
    return "";
  };

  // 押す・つかむ・動かす・拡大
  const drag = useRef<{ x: number; y: number; moved: boolean; node: number | null; add: boolean } | null>(null);
  const local = (e: { clientX: number; clientY: number }): [number, number] => localPoint(canvas.current!, e);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const [sx, sy] = local(e);
      const f = Math.exp(-e.deltaY * 0.0015);
      const v = view.current;
      const k = Math.min(20, Math.max(0.02, v.k * f));
      view.current = { k, tx: sx - ((sx - v.tx) / v.k) * k, ty: sy - ((sy - v.ty) / v.k) * k };
      fit.current = false;
      draw();
    };
    c.addEventListener("wheel", wheel, { passive: false });
    // 試すとき（e2e）: 点の画面の位置
    (c as unknown as { __net: unknown }).__net = {
      point: (value: string) => {
        const { net: cur } = now.current;
        const i = cur.nodes.findIndex((v) => v.value === value);
        const l = lay.current;
        if (i < 0 || !l) return null;
        // 配置が届いてから次のコマで描くまでは、見る位置（全体に合わせる）が前の配置のまま: 描いてから答える
        paint();
        const b = c.getBoundingClientRect();
        const [sx, sy] = toScreen(l.x[i], l.y[i]);
        const k = scaleOf(c);
        return { x: b.left + sx * k, y: b.top + sy * k, rows: cur.nodes[i].rows.length };
      },
      running: () => lay.current?.running ?? false,
    };
    return () => c.removeEventListener("wheel", wheel);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const [sx, sy] = local(e);
    const h = hitAt(sx, sy);
    drag.current = { x: sx, y: sy, moved: false, node: h?.node ?? null, add: e.ctrlKey || e.metaKey || e.shiftKey };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const [sx, sy] = local(e);
    const d = drag.current;
    if (d) {
      if (!d.moved && Math.hypot(sx - d.x, sy - d.y) < 4) return;
      d.moved = true;
      if (d.node !== null) {
        const [wx, wy] = toWorld(sx, sy);
        lay.current?.fix(d.node, wx, wy);
        fit.current = false;
      } else {
        view.current = { ...view.current, tx: view.current.tx + sx - d.x, ty: view.current.ty + sy - d.y };
        d.x = sx;
        d.y = sy;
        fit.current = false;
      }
      draw();
      return;
    }
    const h = hitAt(sx, sy);
    const same = JSON.stringify(h) === JSON.stringify(hover.current);
    hover.current = h;
    const t = tip.current;
    if (t) {
      const text = tipText(h);
      t.textContent = text;
      t.style.display = text ? "block" : "none";
      t.style.left = `${Math.min(sx + 12, (box.current?.clientWidth ?? 0) - 160)}px`;
      t.style.top = `${sy + 12}px`;
    }
    canvas.current!.style.cursor = h ? "pointer" : "grab";
    if (!same) draw();
  };
  const onUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      if (d.node !== null) lay.current?.release(d.node);
      return;
    }
    const [sx, sy] = local(e);
    onPick(hitAt(sx, sy), d.add);
  };
  const onLeave = () => {
    hover.current = null;
    if (tip.current) tip.current.style.display = "none";
    draw();
  };

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden" ref={box} data-panel={p.id}>
      <canvas ref={canvas} className="netCanvas absolute inset-0 touch-none" data-state={running ? "running" : "done"} aria-label="ネットワーク図"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onLeave}
        onDoubleClick={(e) => { const [sx, sy] = local(e); if (!hitAt(sx, sy)) { fit.current = true; draw(); } }} />
      <div ref={tip} className="pointer-events-none absolute z-10 hidden max-w-[16rem] whitespace-pre-line rounded border bg-popover px-2 py-1 text-xs shadow" />
      <div className="absolute right-1 bottom-1 flex gap-1">
        <Button variant="outline" size="xs" className="netFit" title="全体を表示（何もない箇所のダブルクリックでも可能）" onClick={() => { fit.current = true; draw(); }}>全体</Button>
        <Button variant="outline" size="xs" className="netShake" title="配置を再計算" onClick={() => { lay.current?.heat(0.6); setRunning(true); }}>再配置</Button>
      </div>
    </div>
  );
}

// ---- 見え方の編集欄 ------------------------------------------------------------------------------------

export function NetworkFields({ p, opts, setOpts, columns }: ViewFieldsProps) {
  const o = netOpts(opts);
  const set = (patch: Partial<NetOpts>) => {
    const next = { ...o, ...patch };
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(next)) {
      const d = (netOpts({}) as unknown as Record<string, unknown>)[k];
      if (JSON.stringify(x) !== JSON.stringify(d)) out[k] = x;
    }
    setOpts(out);
  };
  const a = st.results.value[p.id]?.answer;
  const cols = a?.columns ?? columns;
  const colOpts = columnOptions(columns.length ? columns : cols);
  const auto = a ? guessCols(a.columns, a.rows as unknown[][]) : [];
  const picked = [...o.cols];
  const setCol = (k: number, c: string) => {
    const xs = [...picked];
    while (xs.length <= k) xs.push("");
    xs[k] = c;
    // 空いたところは詰める
    set({ cols: xs.filter(Boolean) });
  };
  const slots = Math.min(MAX_COLS, Math.max(2, picked.length + 1));
  return (
    <>
      {Array.from({ length: slots }, (_x, k) => (
        <Row key={k} label={`点の列 ${k + 1}`} note={k === 0 && picked.length < 2 && auto.length >= 2 ? `自動: ${auto.join("・")}` : undefined}>
          <Choose value={picked[k] ?? ""} label={`点の列 ${k + 1}`} none={k < 2 ? "自動" : "なし"} options={colOpts.filter(([c]) => c === picked[k] || !picked.includes(c))} onChange={(c) => setCol(k, c)} />
          <i className="inline-block size-2.5 rounded-full" style={{ background: colColor(k) }} />
        </Row>
      ))}
      <Row label="接続方法" note="同じ行の値どうしを線で接続">
        <Choose value={o.how} label="接続方法" options={[["chain", "順に（1 列目–2 列目–3 列目）"], ["star", "1 列目から（1 列目と他の列）"]]} onChange={(x) => set({ how: x as NetOpts["how"] })} />
      </Row>
      <Row label="同じ値">
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={o.same} onCheckedChange={(v) => set({ same: v === true })} aria-label="列が異なっても同じ値は同じ点" />
          列が異なっても同じ値は同じ点（送り元と送り先など）
        </label>
      </Row>
      <Row label="値の区切り" note="1 つの欄に複数の値がある場合の区切り（「A,B」なら ,）。空欄は分割なし">
        <Words value={o.split} label="値の区切り" width="w-16" onChange={(x) => set({ split: x })} />
      </Row>
      <Row label="点の上限" note="上限を超える場合は、行の多い点から表示"><Num value={o.max} label="点の上限" min={10} step="1" onChange={(x) => set({ max: Math.floor(x) })} /></Row>
      <Row label="点の名前">
        <Choose value={o.labels} label="点の名前" options={[["auto", "自動（大きい点・拡大時）"], ["all", "すべて"], ["none", "非表示"]]} onChange={(x) => set({ labels: x as NetOpts["labels"] })} />
      </Row>
      <Note className="pl-[6rem]">点の大きさ = 行の数・線の太さ = 両方の値を持つ行の数。点・線を押すとその行を選択。期間・他のパネルの選択で絞り込んだ行で作り直し</Note>
    </>
  );
}
