// 3D マップの地面の絵: 背景地図を、地面のタイル 1 枚ぶんずつ描く。画面の外に置いた OpenLayers の地図で描くので、2D の地図と同じ
// 背景地図（画像のタイル・ベクトルタイル・社内の座標系の VectorTileServer）が、どれも同じ見た目で地面に載る。
import OlMap from "ol/Map";
import View from "ol/View";
import type BaseLayer from "ol/layer/Base";
import { type BaseMap, sharedBase } from "../map/basemap";
import { baseWay } from "../map/base-way";

/** 1 枚の絵の大きさ（px）と、外に余分に描く幅（縁で文字・記号が切れないように）。 */
export const TILE_PX = 512;
const PAD = 128;
/** 一度に描く枚数（タイルの読み待ちの間、ほかの 1 枚を描く）。 */
const DESKS = 6;
/** 1 枚の読み待ちの上限（読めないタイルのあるサーバーでも先へ進む）。 */
const PATIENCE_MS = 20_000;

export interface Job {
  box: [number, number, number, number];
  /** 早く描きたい順（小さいほど先）。 */
  rank: () => number;
  /** まだ要るか（視野から外れた・地図を変えたものは描かない）。 */
  wanted: () => boolean;
  /** 描き始めた（標高もこのとき読み始める）。 */
  begin: () => void;
  done: (canvas: HTMLCanvasElement | null) => void;
}

/** 1 枚ずつ描く地図。 */
class Desk {
  busy = false;
  private map: OlMap;
  constructor(readonly el: HTMLElement, layer: BaseLayer, private drop: () => void) {
    el.style.width = el.style.height = `${TILE_PX + 2 * PAD}px`;
    this.map = new OlMap({
      target: el, layers: [layer], controls: [], interactions: [], pixelRatio: 1,
      view: new View({ center: [0, 0], resolution: 1000, constrainResolution: false, enableRotation: false, multiWorld: true, minResolution: 0.001, maxResolution: 400_000 }),
    });
  }

  async paint(box: Job["box"], ground: string): Promise<HTMLCanvasElement> {
    const view = this.map.getView();
    view.setCenter([(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]);
    view.setResolution((box[2] - box[0]) / TILE_PX);
    await new Promise<void>((ok) => {
      const timer = window.setTimeout(ok, PATIENCE_MS);
      this.map.once("rendercomplete", () => {
        window.clearTimeout(timer);
        ok();
      });
      this.map.renderSync();
    });
    const out = blank(ground);
    const g = out.getContext("2d")!;
    for (const c of this.el.querySelectorAll<HTMLCanvasElement>(".ol-layer canvas, canvas.ol-layer")) {
      if (!c.width || !c.height) continue;
      const back = (c.parentElement as HTMLElement | null)?.style.backgroundColor;
      if (back) {
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.fillStyle = back;
        g.fillRect(0, 0, TILE_PX, TILE_PX);
      }
      const m = /matrix\(([^)]+)\)/.exec(c.style.transform)?.[1].split(",").map(Number) ?? [1, 0, 0, 1, 0, 0];
      g.globalAlpha = Number(c.parentElement?.style.opacity || c.style.opacity || 1);
      g.setTransform(m[0], m[1], m[2], m[3], m[4] - PAD, m[5] - PAD);
      g.drawImage(c, 0, 0);
      g.globalAlpha = 1;
    }
    return out;
  }

  dispose(): void {
    this.map.setTarget(undefined);
    this.drop();
    this.el.remove();
  }
}

/** 1 色の 1 枚。 */
export function blank(color: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = TILE_PX;
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.fillRect(0, 0, TILE_PX, TILE_PX);
  return c;
}

/** 背景地図 1 つを描く係（変えたら作り直す）。背景地図なしは 1 色。 */
export class Painter {
  private desks: Desk[] = [];
  private queue: Job[] = [];
  private gone = false;
  private ready: Promise<void>;

  /** say: 背景地図を読めなかった理由（読めたら ""）。 */
  constructor(private off: HTMLElement, base: BaseMap | null, private ground: string, say: (problem: string) => void) {
    this.ready = base ? this.open(base).then(() => say(""), (e: Error) => say(`背景地図「${base.label}」の取得に失敗: ${e.message}`)) : Promise.resolve();
  }

  private async open(base: BaseMap): Promise<void> {
    const way = await baseWay(base);
    const got = await Promise.all(Array.from({ length: DESKS }, () => sharedBase(base, way, true)));
    for (const { layer, drop } of got) {
      if (this.gone) {
        drop();
        continue;
      }
      const el = document.createElement("div");
      this.off.appendChild(el);
      this.desks.push(new Desk(el, layer, drop));
    }
  }

  /** 描き待ちの数。 */
  get waiting(): number {
    return this.queue.length + this.desks.filter((d) => d.busy).length;
  }

  add(job: Job): void {
    this.queue.push(job);
    void this.ready.then(() => this.next());
  }

  private next(): void {
    if (this.gone) return;
    // 背景地図なし・読めない: 地の色だけ
    if (!this.desks.length) {
      for (const j of this.queue.splice(0)) {
        const wanted = j.wanted();
        if (wanted) j.begin();
        j.done(wanted ? blank(this.ground) : null);
      }
      return;
    }
    for (const desk of this.desks) {
      if (desk.busy) continue;
      const job = this.take();
      if (!job) return;
      desk.busy = true;
      job.begin();
      void desk.paint(job.box, this.ground).catch(() => blank(this.ground)).then((c) => {
        desk.busy = false;
        if (this.gone) return;
        job.done(c);
        this.next();
      });
    }
  }

  private take(): Job | null {
    let best = -1;
    let rank = Infinity;
    const kept: Job[] = [];
    for (const j of this.queue) {
      if (!j.wanted()) {
        j.done(null);
        continue;
      }
      const r = j.rank();
      if (r < rank) [best, rank] = [kept.length, r];
      kept.push(j);
    }
    this.queue = kept;
    return best < 0 ? null : this.queue.splice(best, 1)[0];
  }

  dispose(): void {
    this.gone = true;
    this.queue = [];
    for (const d of this.desks) d.dispose();
    this.desks = [];
  }
}
