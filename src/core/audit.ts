// 保存・コピーしたものを、MIKAGE の監査ログに残す（窓口 mikage/audit、MIKAGE の core/page_audit.py）。名前・大きさ・SHA-256・行の
// 数・使った表・機密区分だけで、中身は送らない。だれが・どの PC かは MIKAGE が書く。MIKAGE から開いていないときは何もしない。
// QGIS を閉じている間のものは、このページの中で覚えておき、つなぎ直したら送る（ブラウザには残さない）。
import { effect } from "@preact/signals-react";
import { levelOf, type Level, type Used } from "./classification";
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
  "web-spectrum": "スペクトル",
  "web-impact": "影響範囲",
  "web-work": "作業データ",
  "web-note": "分析ノート",
  "web-log": "ログ分析",
  "web-text": "文（引き継ぎメモ・値・リンクなど）",
  "web-etl": "空間 ETL の組み立て",
  "web-icons": "アイコンの設定",
} as const;
export type Action = keyof typeof ACTIONS;

/** 保存・コピーするものの出どころ。 */
export interface Source {
  what: Action;
  /** 使った表と区分（業務の記録が入らないもの: null。印は付けず、監査ログには残す）。 */
  used: Used | null;
  /** 使った表より高い区分にするとき（作成者が上げたダッシュボード）。 */
  raised?: Level | null;
  /** 行の数。 */
  count?: number;
}

/** 付ける区分: 使った表のうちいちばん高いもの（と、作成者が上げた区分）。 */
export const levelFor = (s: Source): Level | null => {
  if (!s.used) return null;
  const x = levelOf(s.used);
  return s.raised && (!x || s.raised.rank > x.rank) ? s.raised : x;
};

interface Event {
  kind: "export" | "copy";
  action: Action;
  name?: string;
  bytes?: number;
  chars?: number;
  sha256?: string;
  count?: number;
  level?: string;
  tables: string[];
}

const MOST = 200;
/** まだ送っていないもの（いつのものか）。 */
let waiting: { at: number; event: Event }[] = [];
let sending: Promise<void> | null = null;

async function send(): Promise<void> {
  while (waiting.length) {
    const part = waiting.slice(0, MOST);
    const now = Date.now();
    await windowFetch("mikage/audit", { events: part.map(({ at, event }) => ({ ...event, late: Math.round((now - at) / 1000) })) }, (m) => new Error(m));
    waiting = waiting.filter((x) => !part.includes(x));
  }
}

/** たまっているものを送る（届かなければ、次に送るときか、つなぎ直したときに）。 */
export function flush(): Promise<void> {
  sending ??= send().catch(() => { /* つなぎ直したら送る */ }).finally(() => { sending = null; });
  return sending;
}

async function sha256(data: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function tell(event: Event): Promise<void> {
  waiting.push({ at: Date.now(), event });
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
