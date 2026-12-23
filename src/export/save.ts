// ファイルに保存する（ブラウザのダウンロード）・文をコピーする。CSV は表計算ソフトが UTF-8 と分かるように BOM を付ける。
// このページのファイルとコピーは、すべてここを通す（tests/unit/save.test.ts）: ファイル名の頭に機密区分の印を付け、MIKAGE の監査ログに残す。
import { levelFor, tellCopied, tellSaved, type Source } from "../core/audit";
import { markedName } from "../core/classification";

export type { Source };

const p2 = (n: number) => String(n).padStart(2, "0");
/** ファイル名に付ける時刻（20261207_0412）。 */
export const fileStamp = (d = new Date()) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
/** ファイル名に使えない文字を除く。 */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, "_").trim().slice(0, 80) || "無題";

/** 保存する。s: 何を・どの表から（機密区分の印と監査ログ）。 */
export function saveBlob(name: string, blob: Blob, s: Source): void {
  const file = markedName(name, levelFor(s));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  void tellSaved(file, blob, s);
}

/** 文字のファイル。text/csv には BOM を付ける。 */
export function saveText(name: string, text: string, type: string, s: Source): void {
  saveBlob(name, new Blob([type === "text/csv" ? "\uFEFF" + text : text], { type }), s);
}

export const saveCsv = (name: string, text: string, s: Source) => saveText(name, text, "text/csv", s);

export function saveCanvas(name: string, canvas: HTMLCanvasElement, s: Source): Promise<void> {
  return new Promise((res, rej) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) saveBlob(name, blob, s);
        res();
      }, "image/png");
    } catch (e) {
      rej(e);
    }
  });
}

/** 文をクリップボードへ（印は付けない: 貼り付け先の形を崩さないため。監査ログには残す）。 */
export async function copyText(text: string, s: Source): Promise<void> {
  await navigator.clipboard.writeText(text);
  void tellCopied(text, s);
}
