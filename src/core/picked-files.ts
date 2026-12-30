// 貼り付けた・選んだファイル（チケットの添付、ナレッジの写真）。

/** ファイルの中身を base64 に。 */
export async function base64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** 貼り付け・ドロップの中のファイル（貼り付けた画像には、時刻の名前を付ける）。 */
export function filesIn(data: DataTransfer | null, head = "画面"): File[] {
  return [...(data?.files ?? [])].map((f) => {
    if (f.name !== "image.png") return f;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return new File([f], `${head}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`, { type: f.type });
  });
}
