// 観測記録 1 件の時点の平面図（SVG）。MIKAGE の記録フォームの平面図（ui/plan_view.py）と同じ見た目: 前が右、四角・丸は状態の色、
// 記録なしは灰色の斜線、目印は薄い灰色、回る部品は角度の向きの腕（記録なしは破線）、移動部品はレールと記録の位置（前の位置は破線の枠）、
// 前の記録から変わった所に「!」。
// 線と文字は currentColor（ダークでも、画像で書き出しても同じ）。形の計算は parts-plan.ts。
import { useId } from "react";
import { type PartDef, type PartValue, along, colorOf, placeAt, places, railPoints, records } from "./obs-parts";
import { type Box, type PlanStep, armLabelBox, around, boundsOf, boxOf, fitLabel, fitTo, isLight, labelOf, moverOf, overlap, posLabel, textWidth, tipOf, turns } from "./parts-plan";

const CHANGED = "#cf222e";
const NO_RECORD = "#9ca3af";
const RAIL = "#64748b";
const PLACE = "#8a6bd1";
const BACKS: Record<string, string> = { 船首: "船尾", 機首: "機尾" };
/** 小さい図の幅（枠に合わせて伸び縮みする）。 */
const SMALL = 200;

/** 小さい図の高さ（平面図の縦横の比で）。 */
const smallHeight = (b: Box) => Math.round(Math.min(120, Math.max(50, ((SMALL - 12) * (b[3] - b[1])) / Math.max(1, b[2] - b[0]) + 12)));

/** size を渡すと、その大きさ（px）で文字も。なければ文字なしの小さい図。 */
export function PlanFigure({ step, front, label, size, px = 11 }: { step: PlanStep; front: string; label: string; size?: { w: number; h: number }; px?: number }) {
  const id = useId();
  const { plan, values, changes, before } = step;
  const b = boundsOf(plan);
  const w = size?.w ?? SMALL;
  const h = size?.h ?? smallHeight(b);
  const fit = fitTo(b, w, h, size ? 14 : 6, size ? px * 1.5 : 0);
  const { k, ox, oy } = fit;
  const x = (v: number) => ox + k * v;
  const y = (v: number) => oy + k * v;
  const colorIn = (d: PartDef, v: PartValue | undefined) => (v?.state ? colorOf(d, v.state) : null);
  const tipText = (d: PartDef) => {
    const was = changes.has(d.id) ? before.get(d.id)?.value : undefined;
    return `${labelOf(d, values.get(d.id)).join(" ")}${was ? `（前の記録から ${changes.get(d.id)}）` : ""}`;
  };
  const badges: [number, number, string][] = [];
  const movers = plan.defs.filter((d) => d.shape === "rail");
  const flat = plan.defs.filter((d) => d.shape !== "turn" && d.shape !== "rail");
  /** 文字を重ねない所（四角・丸の部品と「!」と、もう置いた名前）。 */
  const busy: Box[] = flat.map((d) => { const [x0, y0, x1, y1] = boxOf(d); return [x(x0), y(y0), x(x1), y(y1)]; });

  const shape = (d: PartDef) => {
    const v = values.get(d.id);
    const [x0, y0, x1, y1] = boxOf(d);
    const [bw, bh] = [k * (x1 - x0), k * (y1 - y0)];
    const mark = !records(d);
    const color = colorIn(d, v);
    // 値だけの可動部（状態なし）は、言っていれば地の色
    const said = !mark && !color && Boolean(v);
    const look = mark ? { fill: "currentColor", fillOpacity: 0.12, stroke: "currentColor", strokeOpacity: 0.45 }
      : color ? { fill: color, stroke: "currentColor", strokeOpacity: 0.35 }
        : said ? { fill: "currentColor", fillOpacity: 0.06, stroke: "currentColor", strokeOpacity: 0.7 } : { fill: `url(#${id})`, stroke: NO_RECORD };
    if (changes.has(d.id)) badges.push(d.shape === "circle" ? [x(d.at[0]) + bw * 0.35, y(d.at[1]) - bh * 0.35, d.id] : [x(x1) - 2, y(y0) + 2, d.id]);
    const text = size ? fitLabel(d, v, bw, bh, px) : [];
    return (
      <g key={d.id} data-part={d.id} data-state={v?.state || undefined}>
        <title>{tipText(d)}</title>
        {d.shape === "circle" ? <circle cx={x(d.at[0])} cy={y(d.at[1])} r={bw / 2} strokeWidth={1.2} {...look} />
          : <rect x={x(x0)} y={y(y0)} width={bw} height={bh} rx={size ? 3 : 1.5} strokeWidth={size ? 1.2 : 0.8} {...look} />}
        {text.map((t, i) => (
          <text key={i} x={x((x0 + x1) / 2)} y={y((y0 + y1) / 2) + (i - (text.length - 1) / 2) * px * 1.25} dy="0.35em" textAnchor="middle" fontSize={px}
            fontWeight={i ? 400 : 700} fill={color ? (isLight(color) ? "#24292f" : "#ffffff") : "currentColor"}>{t}</text>
        ))}
      </g>
    );
  };

  const arm = (d: PartDef) => {
    const v = values.get(d.id);
    const angle = v?.angle ?? null;
    const [tx, ty] = tipOf(d, angle);
    const [px0, py0, px1, py1] = [x(d.at[0]), y(d.at[1]), x(tx), y(ty)];
    const color = colorIn(d, v) ?? (angle !== null ? "currentColor" : NO_RECORD);
    const wide = size ? Math.max(4, Math.min(10, k * 6)) : 3.5;
    if (changes.has(d.id)) badges.push([px1 + (size ? 10 : 5), py1 - (size ? 10 : 5), d.id]);
    const r = Math.min(36, (k * d.at[2]) * 0.45);
    // 名前と状態は先の横の空いている所。長ければ名前だけ
    const all = labelOf(d, v).join(" ");
    const text = textWidth(all, px) > Math.min(200, w * 0.5) ? d.name : all;
    const place = size ? armLabelBox([px0, py0], [px1, py1], textWidth(text, px) + 6, px * 1.4, size, px * 1.5, [...busy, ...badges.map(([cx, cy]): Box => [cx - 7, cy - 7, cx + 7, cy + 7])]) : null;
    if (place) busy.push(place);
    return (
      <g key={d.id} data-part={d.id} data-state={v?.state || undefined} data-angle={angle ?? undefined}>
        <title>{tipText(d)}</title>
        <line x1={px0} y1={py0} x2={px1} y2={py1} stroke={color} strokeWidth={wide} strokeLinecap="round" strokeDasharray={angle === null ? `${wide * 1.2} ${wide * 1.8}` : undefined} />
        {size && angle !== null ? (
          <g fill="none" stroke="currentColor" strokeOpacity={0.6}>
            <line x1={px0} y1={py0} x2={px0 + r + 10} y2={py0} strokeDasharray="4 3" />
            {angle % 360 ? <path d={`M ${px0 + r} ${py0} A ${r} ${r} 0 0 ${angle <= 180 ? 1 : 0} ${px0 + r * Math.cos((angle * Math.PI) / 180)} ${py0 + r * Math.sin((angle * Math.PI) / 180)}`} /> : null}
          </g>
        ) : null}
        <circle cx={px0} cy={py0} r={size ? 6 : 3} fill="#ffffff" stroke={color} strokeWidth={size ? 2.5 : 1.5} />
        <circle cx={px1} cy={py1} r={size ? 4 : 2} fill={color} stroke="#ffffff" strokeWidth={size ? 1.5 : 0.5} />
        {place ? <text x={place[0] + 3} y={(place[1] + place[3]) / 2} dy="0.35em" fontSize={px} fontWeight={700} fill="currentColor">{text}</text> : null}
      </g>
    );
  };

  const least = size ? 11 : 6;
  const mover = (d: PartDef) => {
    const v = values.get(d.id);
    const pos = v?.pos ?? null;
    const angle = v?.angle ?? null;
    const corners = moverOf(d, pos, fit, least);
    const [cx, cy] = [(corners[0][0] + corners[2][0]) / 2, (corners[0][1] + corners[2][1]) / 2];
    const r = around(corners);
    const way = (along(d, pos)[2] * Math.PI) / 180;
    const color = colorIn(d, v);
    const points = (c: [number, number][]) => c.map((q) => q.join(",")).join(" ");
    const [tx, ty] = tipOf(d, angle, pos);
    const [ax, ay] = [x(tx), y(ty)];
    const armColor = color ?? (pos !== null || angle !== null ? RAIL : NO_RECORD);
    const wide = size ? Math.max(4, Math.min(9, k * 6)) : 3;
    if (changes.has(d.id)) badges.push([r[2] + 2, r[3], d.id]);
    const old = before.get(d.id)?.value.pos ?? null;
    // 斜めのレールでは、回した枠から文字がはみ出さない幅に
    const level = Math.abs(Math.cos(2 * way)) > 0.97;
    const text = size ? fitLabel(d, v, level ? r[2] - r[0] : r[3] - r[1], r[3] - r[1], px) : [];
    // 名前と位置が中に入らないときは、位置を上（縦のレールは横）に。腕のある側は避ける
    let tag: Box | null = null;
    if (size && pos !== null && text.length < 2) {
      const [tw, th] = [textWidth(posLabel(d, pos), px) + 4, px * 1.4];
      const gap = Math.max(0, 10 - (Math.abs(Math.cos(way)) >= 0.5 ? r[3] - r[1] : r[2] - r[0]) / 2) + 2;
      const over = !(turns(d) && ay < cy - 4);
      const right = !(turns(d) && ax > cx + 4);
      const [lx, ly] = Math.abs(Math.cos(way)) >= 0.5 ? [cx - tw / 2, over ? r[1] - th - gap : r[3] + gap] : [right ? r[2] + gap : r[0] - gap - tw, cy - th / 2];
      const [sx, sy] = [Math.max(2, Math.min(w - tw - 2, lx)), Math.max(0, Math.min(h - th, ly))];
      tag = [sx, sy, sx + tw, sy + th];
      busy.push(tag);
    }
    busy.push(r);
    return (
      <g key={d.id} data-part={d.id} data-state={v?.state || undefined} data-angle={angle ?? undefined} data-pos={pos ?? undefined}>
        <title>{tipText(d)}</title>
        {size && old !== null && (pos === null || Math.abs(old - pos) >= 1) ? (
          <polygon className="planWas" points={points(moverOf(d, old, fit, least))} fill="none" stroke="currentColor" strokeOpacity={0.5} strokeWidth={1.3} strokeDasharray="4 3" />
        ) : null}
        {turns(d) ? (
          <>
            <line x1={cx} y1={cy} x2={ax} y2={ay} stroke={armColor} strokeWidth={wide} strokeLinecap="round" strokeDasharray={angle === null ? `${wide * 1.2} ${wide * 1.8}` : undefined} />
            <circle cx={ax} cy={ay} r={size ? 4 : 2} fill={armColor} stroke="#ffffff" strokeWidth={size ? 1.5 : 0.5} />
          </>
        ) : null}
        <polygon points={points(corners)} strokeWidth={size ? 1.2 : 0.8} strokeLinejoin="round"
          {...(color ? { fill: color, stroke: "currentColor", strokeOpacity: 0.35 } : pos !== null ? { fill: RAIL, stroke: "currentColor", strokeOpacity: 0.35 } : { fill: `url(#${id})`, stroke: NO_RECORD })} />
        {/* 位置の記録なしは、状態の色に白い斜線（描いた所にいるとは限らない） */}
        {color && pos === null ? <polygon points={points(corners)} fill={`url(#${id}w)`} /> : null}
        {text.map((t, i) => (
          <text key={i} x={cx} y={cy + (i - (text.length - 1) / 2) * px * 1.25} dy="0.35em" textAnchor="middle" fontSize={px}
            fontWeight={i ? 400 : 700} fill={color ? (isLight(color) ? "#24292f" : "#ffffff") : pos !== null ? "#ffffff" : "currentColor"}>{t}</text>
        ))}
        {tag ? <text x={(tag[0] + tag[2]) / 2} y={(tag[1] + tag[3]) / 2} dy="0.35em" textAnchor="middle" fontSize={px} fontWeight={700} fill="currentColor">{posLabel(d, pos!)}</text> : null}
      </g>
    );
  };

  /** レール（2 本の線と 10% ごとの目盛り、名前のある位置の印と名前。小さい図は 1 本の線だけ）。stood は部品のいる定位置（札が言う）。 */
  const rail = (d: PartDef, stood: Set<string>) => {
    const ends = railPoints(d).map(([a, c]): [number, number] => [x(a), y(c)]);
    const line = (off: number) => ends.slice(1).flatMap((e, i) => {
      const s = ends[i];
      const long = Math.hypot(e[0] - s[0], e[1] - s[1]);
      if (!long) return [];
      const [dx, dy] = [(-(e[1] - s[1]) / long) * off, ((e[0] - s[0]) / long) * off];
      return [`M ${s[0] + dx} ${s[1] + dy} L ${e[0] + dx} ${e[1] + dy}`];
    }).join(" ");
    if (!size) return <path key={d.id} className="planRail" d={line(0)} fill="none" stroke={RAIL} strokeWidth={1.4} />;
    const gauge = Math.max(2, Math.min(4, d.body[1] * k * 0.18));
    return (
      <g key={d.id} className="planRail" fill="none" stroke={RAIL}>
        {Array.from({ length: 11 }, (_, i) => {
          const [a, c, way] = along(d, i * 10);
          const t = ((way + 90) * Math.PI) / 180;
          const half = gauge + (i % 5 ? 2 : 5);
          return <line key={i} x1={x(a) - half * Math.cos(t)} y1={y(c) - half * Math.sin(t)} x2={x(a) + half * Math.cos(t)} y2={y(c) + half * Math.sin(t)} strokeOpacity={i % 5 ? 0.5 : 1} strokeWidth={i % 10 ? 1.1 : 1.6} />;
        })}
        <path d={`${line(gauge)} ${line(-gauge)}`} strokeWidth={1.4} />
        {places(d).map(([name, pos]) => {
          const [a, c, way] = along(d, pos);
          const [cx, cy] = [x(a), y(c)];
          const half = Math.max(least, d.body[1] * k) / 2 + 3;
          const [tw, th] = [textWidth(name, px) + 2, px * 1.4];
          const level = Math.abs(Math.cos((way * Math.PI) / 180)) >= 0.5;
          const lx = Math.max(2, Math.min(w - tw - 2, level ? cx - tw / 2 : cx - half - tw));
          const ly = level ? cy + half : cy - th / 2;
          const at: Box = [lx, ly, lx + tw, ly + th];
          const free = !stood.has(name) && ly + th <= h && !busy.some((s) => overlap(s, at) > 0);
          if (free) busy.push(at);
          return (
            <g key={name} stroke="none">
              <title>{name}</title>
              <path d={`M ${cx} ${cy - 5} l 5 5 l -5 5 l -5 -5 Z`} fill={PLACE} stroke="#ffffff" />
              {free ? <text x={(at[0] + at[2]) / 2} y={(at[1] + at[3]) / 2} dy="0.35em" textAnchor="middle" fontSize={px} fill={PLACE}>{name}</text> : null}
            </g>
          );
        })}
      </g>
    );
  };

  const drawn = [...flat.filter((d) => !records(d)), ...flat.filter(records)].map(shape);
  // 移動部品（と位置の札）を先に置いて、レールの名前と回る部品の名前はそれを避ける。描く順はレール → 回る部品 → 移動部品
  const moving = movers.map(mover);
  // 部品の下のレールは切り抜く（記録なしの斜線と名前が読めるように）
  const cut = movers.map((d) => moverOf(d, values.get(d.id)?.pos ?? null, fit, least).map((c) => c.join(",")).join(" "));
  // 同じレールの部品がいくつあっても、レールは 1 回
  const rails = [...new Map(movers.map((d) => [d.at.join(), d])).values()].map((d) => rail(d, new Set(movers.filter((m) => m.at.join() === d.at.join()).flatMap((m) => {
    const pos = values.get(m.id)?.pos ?? null;
    return pos === null ? [] : [placeAt(m, pos)];
  }))));
  const arms = plan.defs.filter((d) => d.shape === "turn").map(arm);
  const dot = size ? 7 : 5;
  return (
    <svg className="planFigure block" role="img" aria-label={label} viewBox={`0 0 ${w} ${h}`} {...(size ? { width: w, height: h } : { width: "100%" })}>
      <defs>
        <pattern id={id} width={size ? 6 : 4} height={size ? 6 : 4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={size ? 6 : 4} stroke={NO_RECORD} strokeWidth={size ? 2 : 1.4} strokeOpacity={0.7} />
        </pattern>
        {movers.length ? (
          <pattern id={`${id}w`} width={size ? 6 : 4} height={size ? 6 : 4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2={size ? 6 : 4} stroke="#ffffff" strokeWidth={size ? 3 : 2} strokeOpacity={0.6} />
          </pattern>
        ) : null}
        {movers.length ? (
          <mask id={`${id}m`} maskUnits="userSpaceOnUse" x="0" y="0" width={w} height={h}>
            <rect width={w} height={h} fill="#ffffff" />
            {cut.map((c, i) => <polygon key={i} points={c} fill="#000000" />)}
          </mask>
        ) : null}
      </defs>
      {size ? (
        <g fontSize={px} fill="currentColor" fillOpacity={0.7}>
          <text x={6} y={px * 1.3}>◀ {BACKS[front] ?? "後ろ"}</text>
          <text x={w - 6} y={px * 1.3} textAnchor="end">{front} ▶</text>
        </g>
      ) : null}
      {plan.outline.length ? (
        <polygon points={plan.outline.map(([a, c]) => `${x(a)},${y(c)}`).join(" ")} fill="currentColor" fillOpacity={0.03} stroke="currentColor" strokeOpacity={0.75}
          strokeWidth={size ? 2 : 1.2} strokeLinejoin="round" />
      ) : null}
      {drawn}
      {rails.length ? <g mask={`url(#${id}m)`}>{rails}</g> : null}
      {arms}
      {moving}
      {badges.map(([cx, cy, part]) => (
        <g key={part} className="planChanged" data-part={part} pointerEvents="none">
          <circle cx={cx} cy={cy} r={dot} fill={CHANGED} stroke="#ffffff" />
          <text x={cx} y={cy} dy="0.35em" textAnchor="middle" fontSize={dot * 1.6} fontWeight={700} fill="#ffffff">!</text>
        </g>
      ))}
    </svg>
  );
}
