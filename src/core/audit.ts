// 保存・コピーしたもの（と、エラーと主な操作。core/web-log.ts）を、MIKAGE の監査ログに残す（窓口 mikage/audit、MIKAGE の
// core/page_audit.py）。名前・大きさ・SHA-256・行の数・使った表・機密区分だけで、中身は送らない。だれが・どの PC かは MIKAGE が書く。MIKAGE から開いていないときは何もしない。
// QGIS を閉じている間のものは、このページの中で覚えておき、つなぎ直したら送る（ブラウザには残さない）。
import { effect } from "@preact/signals-react";
import { highest, levelOf, type Marking, type Used } from "./classification";
import { away, returned } from "./link";
import { mikage, windowFetch } from "./mikage";

/** 保存・コピーするもの（監査ログの action。MIKAGE の docs/admin/operations.md「監査ログ」に並べる）。 */
export const ACTIONS = {
  "web-graph": "ネットワーク図",
  "web-sql": "SQL・SPARQL の結果",
  "web-map": "地図",
  "web-stats": "空間・時空間の分析",
  "web-dashboard": "ダッシュボード",
  "web-report": "観測記録の報告書",
  "web-teach": "AI教師データ",
  "web-spectrum": "スペクトル",
  "web-impact": "影響範囲",
  "web-work": "作業データ",
  "web-note": "分析ノート",
  "web-flow": "SQL の組み立ての図",
  "web-log": "ログ分析",
  "web-tickets": "チケット",
  "web-text": "文（引き継ぎメモ・値・リンクなど）",
  "web-etl": "空間 ETL の組み立て",
  "web-icons": "アイコンの設定",
  "web-ticket": "チケット",
} as const;
export type Action = keyof typeof ACTIONS;

/** 保存・コピーするものの出どころ。 */
export interface Source {
  what: Action;
  /** 使った表と区分（業務の記録が入らないもの: null。印は付けず、監査ログには残す）。 */
  used: Used | null;
  /** 使った表に重ねる区分（作成者が上げたダッシュボード）。 */
  raised?: Marking | null;
  /** 行の数。 */
  count?: number;
}

/** 付ける区分: 使った表の区分（と、作成者が上げた区分）を重ねたもの。 */
export const levelFor = (s: Source): Marking | null => (s.used ? highest([levelOf(s.used), s.raised]) : null);

/** 残すもの（MIKAGE の core/page_audit.py の events と同じ形）。 */
export type ToldEvent =
  | { kind: "export" | "copy"; action: Action; name?: string; bytes?: number; chars?: number; sha256?: string; count?: number; level?: string; tables: string[] }
  | {
    kind: "error"; action: "web-read" | "web-shown" | "web-script"; name?: string; message: string; trace?: string; screen?: string; panels?: string[]; version?: string; ms?: number;
    /** 前に送ってから、同じものがあと何回あったか。 */
    repeated?: number;
  }
  | { kind: "open"; action: "web-dashboard"; name: string; id: string }
  | { kind: "edit"; action: "web-publish" | "web-daily"; name: string; result: "ok" | "error"; message?: string; ms: number };

const MOST = 200;
/** QGIS を閉じている間に覚えておく数（古いものから捨てる）。 */
const MOST_WAITING = 2000;
/** ページを閉じても送り終えられる要求の大きさ（ブラウザの上限は、送っている途中のものを合わせて 64 KiB）。 */
const KEEPALIVE = 60_000;
interface Waiting { at: number; event: ToldEvent }
/** まだ送っていないもの（いつのものか）。 */
let waiting: Waiting[] = [];
/** いま送っているもの。 */
let part: Waiting[] = [];
let sending: Promise<void> | null = null;

const bodyOf = (list: Waiting[]) => {
  const now = Date.now();
  return { events: list.map(({ at, event }) => ({ ...event, late: Math.max(0, now - at) / 1000 })) };
};

async function send(): Promise<void> {
  try {
    while (waiting.length) {
      part = waiting.slice(0, MOST);
      const body = bodyOf(part);
      await windowFetch("mikage/audit", body, (m) => new Error(m), JSON.stringify(body).length * 3 < KEEPALIVE);
      waiting = waiting.filter((x) => !part.includes(x));
    }
  } finally {
    part = [];
  }
}

/** ページを閉じるとき: まだ送っていないものを、答えを待たずに送る（入るだけ）。 */
export function tellAll(): void {
  const list = waiting.filter((x) => !part.includes(x));
  while (list.length && new Blob([JSON.stringify(bodyOf(list))]).size > KEEPALIVE) list.splice(Math.floor(list.length / 2));
  if (!list.length || away.peek()) return;
  waiting = waiting.filter((x) => !list.includes(x));
  void windowFetch("mikage/audit", bodyOf(list), (m) => new Error(m), true).catch(() => { waiting = [...list, ...waiting]; });
}

/** たまっているものを送る（届かなければ、次に送るときか、つなぎ直したときに）。 */
export function flush(): Promise<void> {
  sending ??= send().catch(() => { /* つなぎ直したら送る */ }).finally(() => { sending = null; });
  return sending;
}

async function sha256(data: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 1 つ残す（at: いつのものか）。 */
export function tell(event: ToldEvent, at = Date.now()): Promise<void> {
  waiting.push({ at, event });
  if (waiting.length > MOST_WAITING) waiting = waiting.slice(-MOST_WAITING);
  return (sending ?? Promise.resolve()).then(flush);
}

const facts = (s: Source) => {
  const level = levelFor(s);
  return { tables: [...(s.used?.keys() ?? [])], ...(s.count !== undefined ? { count: s.count } : {}), ...(level ? { level: level.name } : {}) };
};

/** 保存したファイルを残す（待たなくてよい）。 */
export async function tellSaved(name: string, blob: Blob, s: Source): Promise<void> {
  if (!mikage.on) return;
  const hash = await blob.arrayBuffer().then(sha256).catch(() => "");
  await tell({ kind: "export", action: s.what, name, bytes: blob.size, ...(hash ? { sha256: hash } : {}), ...facts(s) });
}

/** コピーした文を残す（待たなくてよい）。 */
export async function tellCopied(text: string, s: Source): Promise<void> {
  if (!mikage.on) return;
  const hash = await sha256(new TextEncoder().encode(text).buffer as ArrayBuffer).catch(() => "");
  await tell({ kind: "copy", action: s.what, chars: [...text].length, ...(hash ? { sha256: hash } : {}), ...facts(s) });
}

// QGIS を起動し直してつながったら、たまっているものを送る
effect(() => {
  void returned.value;
  if (!away.value && waiting.length) void flush();
});
