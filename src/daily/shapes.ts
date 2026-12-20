// 多角形の環を Esri の向きに（QGIS_SKYWATCH の mikage/core/shapes.py の polygons_of・esri_rings と同じ）。日次の計算の材料で、
// 画像カタログに「依頼の範囲にかかる画像」を聞く形を MIKAGE と同じ JSON にする。DOM なし。

type Ring = readonly (readonly number[])[];

/** 環の符号つきの面積（度²。反時計回りが正）。 */
export const ringArea = (ring: Ring): number => {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[(i - 1 + ring.length) % ring.length];
    a += p[0] * ring[i][1] - ring[i][0] * p[1];
  }
  return a / 2;
};

/** 点が環の中か（偶奇）。 */
export function inRings(rings: readonly Ring[], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    let j = ring.length - 1;
    for (let i = 0; i < ring.length; i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-300) + xi) inside = !inside;
      j = i;
    }
  }
  return inside;
}

const box = (ring: Ring): [number, number, number, number] => {
  if (!ring.length) return [0, 0, -1, -1];
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** 環を多角形ごとに（外の環、そのあと穴。入れ子の深さで。3 点に満たない環は除く）。 */
export function polygonsOf(rings: readonly Ring[]): Ring[][] {
  const rs = rings.filter((r) => r.length >= 3);
  const areas = rs.map((r) => Math.abs(ringArea(r)));
  const boxes = rs.map(box);
  const holders = rs.map((r, i) => {
    const [x, y] = r[0];
    return rs.flatMap((other, j) => (j !== i && boxes[j][0] <= x && x <= boxes[j][2] && boxes[j][1] <= y && y <= boxes[j][3] && inRings([other], x, y) ? [j] : []));
  });
  const depth = holders.map((h) => h.length);
  const out = new Map<number, Ring[]>();
  const order: number[] = [];
  rs.forEach((r, i) => {
    if (depth[i] % 2 === 0) {
      out.set(i, [r]);
      order.push(i);
    }
  });
  rs.forEach((r, i) => {
    if (depth[i] % 2 !== 1) return;
    const outer = holders[i].filter((j) => depth[j] === depth[i] - 1);
    if (outer.length) {
      // 面積のいちばん小さいもの（同じなら先のもの）
      let best = outer[0];
      for (const j of outer) if (areas[j] < areas[best]) best = j;
      out.get(best)!.push(r);
    } else {
      out.set(i, [r]);
      order.push(i);
    }
  });
  return order.sort((a, b) => a - b).map((i) => out.get(i)!);
}

const signedArea = (ring: Ring): number => {
  let a = 0;
  let j = ring.length - 1;
  for (let i = 0; i < ring.length; i++) {
    a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
    j = i;
  }
  return a;
};

/** Esri の向きの環（外の環は時計回り、穴は反時計回り）。 */
export function esriRings(rings: readonly Ring[]): number[][][] {
  const out: number[][][] = [];
  for (const polygon of polygonsOf(rings)) {
    polygon.forEach((r, i) => {
      const clockwise = signedArea(r) < 0;
      out.push(clockwise === (i === 0) ? r.map((p) => [...p]) : [...r].reverse().map((p) => [...p]));
    });
  }
  return out;
}
