// 移動体のレイヤー（A14）: 1 つのフィード（か履歴ファイル）を、向きで回る船舶・航空機の記号と直近の航跡、寄ったときの名前で描く。
// 最後の報告が古いものは薄く、もっと古いものは消す（MIKAGE の「移動体（AIS・ADS-B）」・ビューアの moving-layer.ts と同じ見え方）。
// 時刻（setTime）を決めると、その時刻の位置（前後の報告から補間）に置く。決めなければライブは最新の位置、履歴は最後の位置。
// 受けたものはページのメモリにだけ置く（閉じれば消える）。
import Feature, { type FeatureLike } from "ol/Feature";
import LineString from "ol/geom/LineString";
import Point from "ol/geom/Point";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import { fromLonLat } from "ol/proj";
import { Fill, Icon, Stroke, Style, Text } from "ol/style";
import { connectFeed, FEED_STATUS_LABEL, type FeedConnection, type FeedStatus } from "./feeds";
import {
  canPlace, detectFields, guessKind, MOVING_KINDS, positionAt, readRecord, recordsOf, trailOf, TrackStore,
  type FeedConfig, type FieldMap, type MovingKind, type Primitive, type Track,
} from "./read";

/** 見え方と持ち方（分）。 */
export interface MovingSettings {
  /** 後ろに描く航跡。 */
  trailMinutes: number;
  /** 最後の報告がこれより古いと薄く。 */
  staleMinutes: number;
  /** これより古いと消す。 */
  removeMinutes: number;
  /** ライブの報告を持っておく時間（時刻を戻して見る分）。 */
  keepMinutes: number;
}

/** 種類ごとの既定（船舶は数秒〜数分ごと、航空機は 1 秒ごとに報告）。 */
export const defaultSettings = (kind: MovingKind): MovingSettings =>
  kind === "aircraft" ? { trailMinutes: 5, staleMinutes: 1, removeMinutes: 5, keepMinutes: 360 } : { trailMinutes: 30, staleMinutes: 10, removeMinutes: 30, keepMinutes: 1440 };

/** 名前を描く解像度（1 画素の m。ズーム 12 くらい）。 */
const LABEL_RESOLUTION = 40;
/** ライブで描き直す最短の間（ミリ秒）。 */
const FRAME = 1000;
/** 列を探すメッセージの数（それで見つからなければ理由を出す）。 */
const DETECT_TRIES = 20;

export const KIND_COLORS: Record<MovingKind, string> = { ship: "#1971c2", aircraft: "#e8590c" };

/** 船（とがった船首）か航空機（上向き）、向きがなければ丸。 */
export function symbolCanvas(kind: MovingKind, color: string, pointed: boolean, size = 24): HTMLCanvasElement {
  const ratio = Math.min(3, Math.ceil(globalThis.devicePixelRatio || 1));
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * ratio;
  const ctx = canvas.getContext("2d")!;
  ctx.scale((ratio * size) / 24, (ratio * size) / 24);
  ctx.fillStyle = color;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (!pointed) ctx.arc(12, 12, 5, 0, Math.PI * 2);
  else if (kind === "ship") {
    ctx.moveTo(12, 2);
    ctx.lineTo(17, 9);
    ctx.lineTo(17, 21);
    ctx.lineTo(7, 21);
    ctx.lineTo(7, 9);
  } else {
    for (const [x, y] of [[12, 1.5], [13.6, 8], [22, 13], [22, 15], [13.6, 13], [13.2, 18.5], [16, 21], [16, 22.5], [12, 21.5], [8, 22.5], [8, 21], [10.8, 18.5], [10.4, 13], [2, 15], [2, 13], [10.4, 8]] as const) ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
  return canvas;
}

/** 1 つの移動体の描いたもの。 */
export interface Drawn {
  track: Track;
  trail: LineString | null;
  dir: number | null;
  faded: boolean;
  interpolated: boolean;
  label: string;
  /** 置いた位置の報告の時刻。 */
  fixTime: number;
  speed: number | null;
  key: string;
}

export interface MovingLayerOptions {
  feed: FeedConfig;
  settings?: Partial<MovingSettings>;
  /** つながない（履歴ファイルの報告を addRows で足す）。 */
  history?: boolean;
  /** MIKAGE の中継（定期取得で直接読めないとき）。 */
  relay?: (() => Promise<unknown>) | null;
  /** 様子（状態・数・列）が変わったとき。 */
  onChange?: () => void;
  now?: () => number;
}

export class MovingLayer {
  readonly feed: FeedConfig;
  readonly store = new TrackStore();
  readonly source = new VectorSource<Feature>();
  readonly layer: VectorLayer<VectorSource<Feature>>;
  readonly history: boolean;
  kind: MovingKind;
  settings: MovingSettings;
  mapping: FieldMap;
  status: FeedStatus = "connecting";
  statusDetail = "";
  received = 0;
  skipped = 0;

  private readonly given: FieldMap;
  private readonly drawnById = new Map<string, { feature: Feature; drawn: Drawn }>();
  private readonly byFeature = new WeakMap<FeatureLike, Drawn>();
  private readonly symbols = new Map<string, Style>();
  private readonly canvases = new Map<string, HTMLCanvasElement>();
  private connection: FeedConnection | null = null;
  private time: number | null = null;
  private tries = 0;
  private frame: ReturnType<typeof setTimeout> | null = null;
  private lastFrame = 0;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readonly kindFixed: boolean;
  private readonly keys = new Set<string>();
  private labelColor = "#111111";
  private haloColor = "#ffffff";

  constructor(private readonly options: MovingLayerOptions) {
    this.feed = options.feed;
    this.history = Boolean(options.history);
    this.kind = options.feed.kind ?? "ship";
    this.kindFixed = Boolean(options.feed.kind);
    this.settings = { ...defaultSettings(this.kind), ...options.settings };
    this.given = { ...options.feed.fields };
    this.mapping = { ...this.given };
    this.layer = new VectorLayer({ source: this.source, style: (f, r) => this.style(f, r), updateWhileAnimating: false, updateWhileInteracting: false });
    if (!this.history) {
      this.connection = connectFeed(options.feed, {
        onMessage: (data, at) => this.ingest(data, at),
        onStatus: (status, detail) => {
          this.status = status;
          this.statusDetail = detail ?? "";
          options.onChange?.();
        },
        onFields: (fields) => {
          for (const [role, name] of Object.entries(fields)) if (!this.given[role as keyof FieldMap]) this.given[role as keyof FieldMap] = name;
          this.mapping = { ...this.mapping, ...this.given };
        },
      }, options.relay ?? null);
      // 時間が経つと薄く・消える。古い報告は忘れる
      this.ticker = setInterval(() => {
        this.store.prune(this.now() - this.settings.keepMinutes * 60_000);
        this.schedule();
      }, 5000);
    } else this.status = "open";
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** 見ている時刻（null はライブ・履歴の最後）。 */
  shownTime(): number | null {
    return this.time;
  }

  setTime(t: number | null): void {
    if (t === this.time) return;
    this.time = t;
    this.render();
  }

  /** 名前の色（画面の色に合わせる）。 */
  setInk(text: string, halo: string): void {
    if (text === this.labelColor && halo === this.haloColor) return;
    this.labelColor = text;
    this.haloColor = halo;
    this.layer.changed();
  }

  /** 見え方を変える（パネルの編集）。 */
  setSettings(s: Partial<MovingSettings>): void {
    this.settings = { ...defaultSettings(this.kind), ...s };
    this.options.settings = s;
    this.render();
  }

  ingest(data: unknown, receivedAt: number): void {
    this.addRows(recordsOf(data), receivedAt);
  }

  /** 報告（平らな行）を足す（はじめに役割の列を探す）。 */
  addRows(rows: Record<string, Primitive>[], receivedAt = this.now()): void {
    if (!rows.length) return;
    if (!canPlace(this.mapping)) {
      for (const row of rows.slice(0, 50)) for (const k of Object.keys(row)) this.keys.add(k);
      this.mapping = detectFields(this.keys, this.given);
      if (!this.kindFixed) {
        const kind = guessKind(this.keys);
        if (kind !== this.kind) {
          this.kind = kind;
          this.settings = { ...defaultSettings(kind), ...this.options.settings };
        }
      }
      if (!canPlace(this.mapping)) {
        this.skipped += rows.length;
        if (++this.tries === DETECT_TRIES || this.history) {
          const missing = (["id", "lat", "lon"] as const).filter((r) => !this.mapping[r]).map((r) => ({ id: "ID", lat: "緯度", lon: "経度" })[r]);
          this.statusDetail = `${missing.join("・")}の列なし（設定ファイルの movingFeeds の fields で指定）`;
        }
        this.options.onChange?.();
        return;
      }
      this.statusDetail = this.connection?.relayed() ? "MIKAGE が中継" : "";
    }
    let added = 0;
    for (const row of rows) {
      const record = readRecord(row, this.mapping, receivedAt);
      if (!record) {
        this.skipped++;
        continue;
      }
      if (this.store.add(record)) added++;
    }
    this.received += added;
    if (this.history) this.render();
    else this.schedule();
    this.options.onChange?.();
  }

  private schedule(): void {
    if (this.frame) return;
    const wait = Math.max(0, FRAME - (performance.now() - this.lastFrame));
    this.frame = setTimeout(() => {
      this.frame = null;
      this.render();
    }, wait);
  }

  /** 移動体を見ている時刻の位置に置き、航跡を引き、消えたものを外す。 */
  render(): void {
    this.lastFrame = performance.now();
    const range = this.store.range();
    const live = this.time === null && !this.history;
    const at = this.time ?? (this.history ? (range?.[1] ?? this.now()) : this.now());
    const { trailMinutes, staleMinutes, removeMinutes } = this.settings;
    // 時刻を決めていない履歴は、どれも最後の報告に（古いものは薄く）
    const hold = this.time === null && this.history ? Infinity : removeMinutes * 60_000;
    const seen = new Set<string>();
    const added: Feature[] = [];
    for (const track of this.store.tracks.values()) {
      const last = track.fixes[track.fixes.length - 1];
      if (!last) continue;
      const p = live ? { lon: last.lon, lat: last.lat, dir: last.dir, speed: last.speed, age: Math.max(0, at - last.t), interpolated: false } : positionAt(track, at, { hold });
      if (!p || p.age > hold) continue;
      seen.add(track.id);
      const faded = p.age > staleMinutes * 60_000;
      const key = `${p.lon},${p.lat},${p.dir},${faded},${last.t},${track.name}`;
      let entry = this.drawnById.get(track.id);
      if (entry && entry.drawn.key === key && live) continue;
      const trail = trailMinutes > 0 ? trailOf(track, at - trailMinutes * 60_000, at, [p.lon, p.lat]) : [];
      const drawn: Drawn = {
        track, trail: trail.length >= 2 ? new LineString(trail.map((c) => fromLonLat(c))) : null, dir: p.dir, faded, interpolated: p.interpolated,
        label: track.name ?? track.id, fixTime: live ? last.t : at - p.age, speed: p.speed, key,
      };
      if (!entry) {
        const feature = new Feature({ geometry: new Point(fromLonLat([p.lon, p.lat])) });
        feature.setId(`moving:${this.feed.label}:${track.id}`);
        entry = { feature, drawn };
        this.drawnById.set(track.id, entry);
        added.push(feature);
      } else {
        entry.drawn = drawn;
        (entry.feature.getGeometry() as Point).setCoordinates(fromLonLat([p.lon, p.lat]));
      }
      this.byFeature.set(entry.feature, drawn);
    }
    for (const [id, entry] of this.drawnById) {
      if (seen.has(id)) continue;
      this.source.removeFeature(entry.feature);
      this.drawnById.delete(id);
    }
    for (const f of added) this.source.addFeature(f);
    this.layer.changed();
    this.options.onChange?.();
  }

  /** 見えている移動体の数。 */
  shown(): number {
    return this.drawnById.size;
  }

  private style(feature: FeatureLike, resolution: number): Style[] {
    const drawn = this.byFeature.get(feature);
    if (!drawn) return [];
    const kind = this.kind;
    const color = KIND_COLORS[kind];
    const pointed = drawn.dir !== null;
    const step = pointed ? Math.round(drawn.dir! / 5) % 72 : 0;
    const key = `${kind}|${pointed}|${drawn.faded}|${step}`;
    let symbol = this.symbols.get(key);
    if (!symbol) {
      let canvas = this.canvases.get(`${kind}|${pointed}`);
      if (!canvas) this.canvases.set(`${kind}|${pointed}`, (canvas = symbolCanvas(kind, color, pointed)));
      symbol = new Style({ image: new Icon({ img: canvas, scale: 24 / canvas.width, opacity: drawn.faded ? 0.4 : 1, rotation: (step * 5 * Math.PI) / 180, rotateWithView: true }), zIndex: 2 });
      this.symbols.set(key, symbol);
    }
    const styles: Style[] = [];
    if (drawn.trail) styles.push(new Style({ geometry: drawn.trail, stroke: new Stroke({ color: drawn.faded ? `${color}55` : `${color}aa`, width: 1.5 }), zIndex: 1 }));
    styles.push(symbol);
    if (resolution < LABEL_RESOLUTION) {
      styles.push(new Style({
        text: new Text({ text: drawn.label, font: "12px system-ui, sans-serif", offsetY: -16, fill: new Fill({ color: this.labelColor }), stroke: new Stroke({ color: this.haloColor, width: 3 }), overflow: true }),
        zIndex: 3,
      }));
    }
    return styles;
  }

  /** 地物の移動体（指したときの説明）。 */
  drawnOf(feature: FeatureLike): Drawn | null {
    return this.byFeature.get(feature) ?? null;
  }

  /** 様子の言葉（受信中・n 件・…）。 */
  statusText(): string {
    const parts = [this.history ? "履歴" : FEED_STATUS_LABEL[this.status], `${this.store.tracks.size.toLocaleString()} 件`];
    if (this.store.dropped) parts.push(`上限で ${this.store.dropped.toLocaleString()} 件を除外`);
    if (this.statusDetail) parts.push(this.statusDetail);
    return parts.join("・");
  }

  kindText(): string {
    return MOVING_KINDS[this.kind];
  }

  close(): void {
    this.connection?.close();
    this.connection = null;
    if (this.ticker) clearInterval(this.ticker);
    if (this.frame) clearTimeout(this.frame);
    this.ticker = null;
    this.frame = null;
    this.status = "closed";
  }
}
