// 同梱の絵（Tabler Icons の線の絵）を src/icons/glyphs.ts に書き出す。絵を足すときは LIST に足して `npm run icons`。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../node_modules/@tabler/icons/icons/outline/", import.meta.url));
const OUT = fileURLToPath(new URL("../src/icons/glyphs.ts", import.meta.url));
const VERSION = JSON.parse(readFileSync(new URL("../node_modules/@tabler/icons/package.json", import.meta.url), "utf-8")).version;

/** [Tabler の名前, 画面の名前]。並びは選ぶ画面の並び。 */
const LIST = [
  ["ship", "船"], ["speedboat", "小型船"], ["submarine", "潜水艦"], ["anchor", "錨（港）"], ["fish", "魚"],
  ["plane", "飛行機"], ["helicopter", "ヘリコプター"], ["drone", "ドローン"], ["rocket", "ロケット"], ["satellite", "衛星"],
  ["car", "車"], ["truck", "トラック"], ["tank", "戦車"], ["train", "列車"], ["container", "コンテナ"],
  ["building", "建物"], ["building-factory-2", "工場"], ["building-warehouse", "倉庫"], ["building-airport", "空港"], ["building-broadcast-tower", "電波塔"],
  ["home", "家"], ["door", "扉"], ["radar", "レーダー"], ["antenna", "アンテナ"], ["bolt", "電気"],
  ["user", "人"], ["users", "人々"], ["id", "身分証"], ["military-rank", "階級"], ["shield", "盾"],
  ["flag", "旗"], ["map-pin", "地点"], ["map", "地図"], ["world", "地球"], ["target", "目標"],
  ["eye", "目"], ["camera", "カメラ"], ["photo", "画像"], ["file-text", "書類"], ["list", "一覧"],
  ["tag", "札"], ["category", "分類"], ["calendar-event", "予定"], ["clock", "時刻"], ["bell", "知らせ"],
  ["alert-triangle", "注意"], ["flame", "火"], ["star", "星"],
];

const out = [];
for (const [id, label] of LIST) {
  const svg = readFileSync(`${DIR}${id}.svg`, "utf-8");
  const paths = [...svg.matchAll(/<path\b([^>]*)\/?>/g)].map((m) => m[1]).filter((a) => !/stroke="none"/.test(a)).map((a) => /\bd="([^"]+)"/.exec(a)[1]);
  if (!paths.length || /<(circle|rect|line|polyline|polygon|ellipse)\b/.test(svg)) throw new Error(`${id}: path だけの絵でない`);
  out.push(`  { id: ${JSON.stringify(id)}, label: ${JSON.stringify(label)}, d: ${JSON.stringify(paths)} },`);
}
writeFileSync(OUT, `// scripts/icons.mjs が書き出したもの（手で直さない）。Tabler Icons ${VERSION}（MIT、https://tabler.io/icons）の線の絵（24×24、線の太さ 2）。
export interface Glyph { id: string; label: string; d: string[] }
export const GLYPHS: Glyph[] = [
${out.join("\n")}
];
`);
console.log(`${LIST.length} の絵を書き出した: ${OUT}`);
