// 観測記録 1 件の時点の平面図（SVG）。MIKAGE の記録フォームの平面図（ui/plan_view.py）と同じ見た目: 前が右、四角・丸は状態の色、
// 記録なしは灰色の斜線、目印は薄い灰色、回る部品は角度の向きの腕（記録なしは破線）、前の記録から変わった所に「!」。
// 線と文字は currentColor（ダークでも、画像で書き出しても同じ）。形の計算は parts-plan.ts。
import { useId } from "react";
import { type PartDef, type PartValue, colorOf, records } from "./obs-parts";
import { type Box, type PlanStep, armLabelBox, boundsOf, boxOf, fitLabel, fitTo, isLight, labelOf, textWidth, tipOf } from "./parts-plan";

const CHANGED = "#cf222e";
const NO_RECORD = "#9ca3af";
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
  const { k, ox, oy } = fitTo(b, w, h, size ? 14 : 6, size ? px * 1.5 : 0);
  const x = (v: number) => ox + k * v;
  const y = (v: number) => oy + k * v;
  const colorIn = (d: PartDef, v: PartValue | undefined) => (v?.state ? colorOf(d, v.state) : null);
  const tipText = (d: PartDef) => {
    const was = changes.has(d.id) ? before.get(d.id)?.value : undefined;
    return `${labelOf(d, values.get(d.id)).join(" ")}${was ? `（前の記録から ${changes.get(d.id)}）` : ""}`;
  };
  const badges: [number, number, string][] = [];
  /** 文字を重ねない所（四角・丸の部品と「!」と、もう置いた名前）。 */
  const busy: Box[] = plan.defs.filter((d) => d.shape !== "turn").map((d) => { const [x0, y0, x1, y1] = boxOf(d); return [x(x0), y(y0), x(x1), y(y1)]; });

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

  const flat = plan.defs.filter((d) => d.shape !== "turn");
  const drawn = [...flat.filter((d) => !records(d)), ...flat.filter(records)].map(shape);
  const arms = plan.defs.filter((d) => d.shape === "turn").map(arm);
  const dot = size ? 7 : 5;
  return (
    <svg className="planFigure block" role="img" aria-label={label} viewBox={`0 0 ${w} ${h}`} {...(size ? { width: w, height: h } : { width: "100%" })}>
      <defs>
        <pattern id={id} width={size ? 6 : 4} height={size ? 6 : 4} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={size ? 6 : 4} stroke={NO_RECORD} strokeWidth={size ? 2 : 1.4} strokeOpacity={0.7} />
        </pattern>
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
      {arms}
      {badges.map(([cx, cy, part]) => (
        <g key={part} className="planChanged" data-part={part} pointerEvents="none">
          <circle cx={cx} cy={cy} r={dot} fill={CHANGED} stroke="#ffffff" />
          <text x={cx} y={cy} dy="0.35em" textAnchor="middle" fontSize={dot * 1.6} fontWeight={700} fill="#ffffff">!</text>
        </g>
      ))}
    </svg>
  );
}
