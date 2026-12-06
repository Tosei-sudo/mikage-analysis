// ファイルに保存する（ブラウザのダウンロード）。CSV は表計算ソフトが UTF-8 と分かるように BOM を付ける。
const p2 = (n: number) => String(n).padStart(2, "0");
/** ファイル名に付ける時刻（20261207_0412）。 */
export const fileStamp = (d = new Date()) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}`;
/** ファイル名に使えない文字を除く。 */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|\r\n\t]+/g, "_").trim().slice(0, 80) || "無題";

export function saveBlob(name: string, blob: Blob): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** 文字のファイル。text/csv には BOM を付ける。 */
export function saveText(name: string, text: string, type: string): void {
  saveBlob(name, new Blob([type === "text/csv" ? "﻿" + text : text], { type }));
}

export const saveCsv = (name: string, text: string) => saveText(name, text, "text/csv");

export function saveCanvas(name: string, canvas: HTMLCanvasElement): Promise<void> {
  return new Promise((res, rej) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) saveBlob(name, blob);
        res();
      }, "image/png");
    } catch (e) {
      rej(e);
    }
  });
}
