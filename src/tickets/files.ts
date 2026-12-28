// 添付ファイル: 選んだ・貼り付けたファイルを送る、開く（画像はその場で、ほかは保存）。
import { status } from "../core/esri";
import { saveBlob } from "../export/save";
import type { TicketFile } from "./api";
import { ask, call } from "./api";
import { ticketTables } from "./list/csv";
import { levelOfRow } from "./levels";
import { sizeWord } from "./model";
import * as st from "./state";

/** ファイルの中身を base64 に。 */
async function base64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** 送れないファイル（大きすぎる・空）の理由。 */
export function refusedFile(f: File): string {
  const max = st.home.peek()?.fileMax ?? 10 * 1024 * 1024;
  return !f.size ? `${f.name}: 空のファイルは添付不可` : f.size > max ? `${f.name}: 添付は ${sizeWord(max)} まで（${sizeWord(f.size)}）` : "";
}

/** 付け終えたファイル。コメントの送信だけに失敗して押し直したとき、同じものを 2 つ付けない。 */
const attached = new WeakMap<File, { ticket: string; file: TicketFile }>();

/** 添付する（1 つずつ。送れなかったものは理由を出す）。答えは付いたもの。 */
export async function attachFiles(ticket: string, files: File[]): Promise<TicketFile[]> {
  const out: TicketFile[] = [];
  for (const f of files) {
    const before = attached.get(f);
    if (before?.ticket === ticket) {
      out.push(before.file);
      continue;
    }
    const why = refusedFile(f);
    if (why) {
      status(why, "warn");
      continue;
    }
    try {
      const { file } = await call<{ file: TicketFile }>("attach", { ticket, name: f.name, type: f.type || "application/octet-stream", data: await base64(f) });
      attached.set(f, { ticket, file });
      out.push(file);
    } catch (e) {
      status(`${f.name} の添付に失敗: ${(e as Error).message}`, "bad");
    }
  }
  return out;
}

export async function readFile(ticket: string, id: number): Promise<{ name: string; blob: Blob }> {
  const v = await call<{ name: string; type: string; data: string }>(ask("file", { ticket, id }));
  return { name: v.name, blob: new Blob([Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0))], { type: v.type }) };
}
/** その場で見られる画像か（SVG は中のスクリプトのため、保存だけ）。 */
export const isPicture = (f: TicketFile): boolean => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(f.type);

export async function saveFile(ticket: string, f: TicketFile): Promise<void> {
  try {
    const { name, blob } = await readFile(ticket, f.id);
    const row = st.rowOf(ticket) ?? (st.whole.peek()?.ticket.id === ticket ? st.whole.peek()!.ticket : undefined);
    saveBlob(name, blob, { what: "web-tickets", used: ticketTables(), raised: row ? levelOfRow(row) : null });
  } catch (e) {
    status(`${f.name} の取得に失敗: ${(e as Error).message}`, "bad");
  }
}

/** 貼り付け・ドロップの中のファイル（貼り付けた画像には、時刻の名前を付ける）。 */
export function filesIn(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].map((f) => {
    if (f.name !== "image.png") return f;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return new File([f], `画面_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`, { type: f.type });
  });
}
