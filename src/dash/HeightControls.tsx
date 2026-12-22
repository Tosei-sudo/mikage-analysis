// 3D マップのレイヤーの高さの欄（地図のパネルの描き方の下）: 高さの元・基準・補正・地面まで下ろすか（map/spec.ts の HeightSpec）。
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { type HeightSpec, type LayerSpec } from "../map/spec";
import { type Drop, FADE, type Kind3d, dropOf } from "../map3d/rise";

/** 高さの列の見当。 */
const TALL = /alt|height|elev|高度|高さ|標高|海抜/i;
const FADES = [0.2, 0.4, 0.6, 0.8, 1];
/** 「地面まで下ろす」の言葉（形ごと）。 */
const DROPS: Record<Kind3d, [Drop, string][]> = {
  line: [["wall", "幕"], ["posts", "頂点の縦線"], ["none", "下ろさない"]],
  area: [["none", "下ろさない"], ["wall", "立体"]],
  point: [["posts", "縦線"], ["none", "下ろさない"]],
};

export function HeightControls({ spec, kinds, numbers, onChange }: { spec: LayerSpec; kinds: Kind3d[]; numbers: string[]; onChange: (h: HeightSpec | undefined) => void }) {
  const h: HeightSpec = spec.height ?? { from: "z", base: "sea" };
  const put = (patch: Partial<HeightSpec>) => {
    const next: HeightSpec = { ...h, ...patch };
    for (const k of Object.keys(next) as (keyof HeightSpec)[]) if (next[k] === undefined) delete next[k];
    onChange(next.from === "z" && next.base === "sea" && Object.keys(next).length === 2 ? undefined : next);
  };
  const area = kinds.includes("area");
  const kind = kinds.length === 1 ? kinds[0] : null;
  const drops: [Drop | "", string][] = kind ? DROPS[kind] : [["", "形に合わせる"], ["wall", "幕・立体"], ["posts", "縦線"], ["none", "下ろさない"]];
  const drop = kind ? dropOf(kind, h.drop) : h.drop ?? "";
  const pick = (now: string | undefined) => (now && !numbers.includes(now) ? [now, ...numbers] : numbers);
  const flat = h.from === "none";
  return (
    <>
      <NativeSelect size="sm" value={h.from} aria-label="高さの元" onChange={(e) => {
        const from = e.target.value as HeightSpec["from"];
        put({ from, top: undefined, col: from === "column" ? h.col ?? numbers.find((c) => TALL.test(c)) ?? numbers[0] ?? "" : undefined });
      }}>
        <NativeSelectOption value="z">形の Z の値</NativeSelectOption>
        <NativeSelectOption value="column">列の値</NativeSelectOption>
        <NativeSelectOption value="none">地面に貼る</NativeSelectOption>
      </NativeSelect>
      {h.from === "column" ? (
        <NativeSelect size="sm" value={h.col ?? ""} aria-label="高さの列" onChange={(e) => put({ col: e.target.value })}>
          {area ? <NativeSelectOption value="">{"下限: なし（0 m）"}</NativeSelectOption> : h.col ? null : <NativeSelectOption value="">列を選択</NativeSelectOption>}
          {pick(h.col).map((c) => <NativeSelectOption key={c} value={c}>{area ? `下限: ${c}` : c}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
      {area && !flat ? (
        <NativeSelect size="sm" value={h.top ?? ""} aria-label={h.from === "z" ? "厚みの列" : "上限の列"} title="面を、下から上までの立体に" onChange={(e) => put({ top: e.target.value || undefined })}>
          <NativeSelectOption value="">{h.from === "z" ? "厚み: なし（面のまま）" : "上限: なし（面のまま）"}</NativeSelectOption>
          {pick(h.top).map((c) => <NativeSelectOption key={c} value={c}>{h.from === "z" ? "厚み" : "上限"}: {c}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
      {flat ? null : (
        <>
          <NativeSelect size="sm" value={h.base} aria-label="高さの基準" onChange={(e) => put({ base: e.target.value as HeightSpec["base"] })}>
            <NativeSelectOption value="sea">海抜</NativeSelectOption>
            <NativeSelectOption value="ground">地面から</NativeSelectOption>
          </NativeSelect>
          <NativeSelect size="sm" value={h.unit ?? "m"} aria-label="高さの単位" onChange={(e) => put({ unit: e.target.value === "ft" ? "ft" : undefined })}>
            <NativeSelectOption value="m">m</NativeSelectOption>
            <NativeSelectOption value="ft">ft</NativeSelectOption>
          </NativeSelect>
          <label className="inline-flex items-center gap-1 text-xs" title="値に足す（楕円体高のデータを海抜に合わせるときは、ジオイド高を引く: 例 -37）">
            補正
            <Input type="number" step="any" className="h-7 w-20 text-xs" value={h.add ?? ""} placeholder="0" aria-label="高さの補正（m）" onChange={(e) => {
              const v = Number(e.target.value);
              put({ add: e.target.value.trim() && Number.isFinite(v) && v !== 0 ? v : undefined });
            }} />
            m
          </label>
          <NativeSelect size="sm" value={drop} aria-label="地面まで下ろす" onChange={(e) => put({ drop: (e.target.value || undefined) as HeightSpec["drop"] })}>
            {drops.map(([k, l]) => <NativeSelectOption key={k} value={k}>地面まで: {l}</NativeSelectOption>)}
          </NativeSelect>
          {drop !== "none" || h.top ? (
            <NativeSelect size="sm" value={String(h.fade ?? FADE)} aria-label="幕・立体の濃さ" onChange={(e) => put({ fade: Number(e.target.value) === FADE ? undefined : Number(e.target.value) })}>
              {(FADES.includes(h.fade ?? FADE) ? FADES : [h.fade!, ...FADES]).map((x) => <NativeSelectOption key={x} value={String(x)}>濃さ {Math.round(x * 100)}%</NativeSelectOption>)}
            </NativeSelect>
          ) : null}
        </>
      )}
    </>
  );
}
