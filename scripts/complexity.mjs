// 分岐の数の台帳: npm run complexity（npm run check の中でも流れる）
// 分岐の数（oxlint の complexity。.oxlintrc.json の max を超えたもの）を標準入力から読み、scripts/complexity.json と比べる。
// 台帳にない関数が超えた・台帳より増えたときは失敗。減った・なくなった・別のファイルに移ったものは知らせるだけ。
//   npm run complexity -- --write    減った分・なくなった分・移った分を台帳に書く（増えたものがあれば書かない）
//   npm run complexity -- --accept   増えたものも書く（分けられない理由を PR に書くとき）
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEDGER = join(root, "scripts", "complexity.json");

/** oxlint が名前を言わない関数（型付きの const・引数に渡すもの）の呼び名を、手前の文から決める。 */
export function nameBefore(text) {
  const tail = text.slice(-300);
  const given = /(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]*(?:=>[^=;]*)?)?=\s*(?:async\s*)?$/.exec(tail);
  if (given) return given[1];
  const inside = /([\w$]+)\s*(\(|=\{|:|=)\s*(?:async\s*)?$/.exec(tail);
  return inside ? `${inside[1]}${inside[2] === "(" ? "(…)" : ""}` : "（名前なし）";
}

/** 測った関数 {file, name, value} を「ファイル#名前」→ 値に。同じ名前は大きい順に「 (2)」…を付ける。 */
export function tableOf(functions) {
  const out = {};
  const sorted = [...functions].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : b.value - a.value));
  for (const f of sorted) {
    const key = `${f.file}#${f.name}`;
    let at = key;
    for (let n = 2; at in out; n++) at = `${key} (${n})`;
    out[at] = f.value;
  }
  return out;
}

/** 台帳と今の値: raised（失敗）・lowered・gone・moved（知らせるだけ）。 */
export function compare(ledger, now) {
  const raised = [], lowered = [], moved = [];
  const gone = new Set(Object.keys(ledger).filter((key) => !(key in now)));
  const nameOf = (key) => key.slice(key.indexOf("#") + 1);
  for (const [key, value] of Object.entries(now)) {
    if (key in ledger) {
      if (value > ledger[key]) raised.push({ key, value, was: ledger[key] });
      else if (value < ledger[key]) lowered.push({ key, value, was: ledger[key] });
      continue;
    }
    const from = [...gone].find((old) => nameOf(old) === nameOf(key) && ledger[old] >= value);
    if (from === undefined) raised.push({ key, value, was: null });
    else {
      gone.delete(from);
      moved.push({ key, value, from, was: ledger[from] });
    }
  }
  return { raised, lowered, moved, gone: [...gone].map((key) => ({ key, was: ledger[key] })) };
}

/** oxlint の答え（標準入力の JSON）から、超えた関数を集める。 */
function measured(text) {
  let report;
  try { report = JSON.parse(text); } catch { throw new Error(`oxlint の答えを読めない（npm run complexity で流す）: ${text.slice(0, 300)}`); }
  if (!report.number_of_files) throw new Error("oxlint が src を読めない");
  return report.diagnostics.map((d) => {
    const got = /^(?:.*`(.+)` )?.*has a complexity of (\d+)\./.exec(d.message);
    if (d.code !== "eslint(complexity)" || !got) throw new Error(`oxlint の答えを読めない: ${d.filename} ${d.message}`);
    const file = d.filename.replaceAll("\\", "/");
    const { offset, line } = d.labels[0].span;
    const name = got[1] ?? nameBefore(readFileSync(join(root, file)).subarray(0, offset).toString());
    return { file, name, value: Number(got[2]), line };
  });
}

function main(args) {
  const functions = measured(readFileSync(0, "utf-8"));
  const now = tableOf(functions);
  const ledger = JSON.parse(readFileSync(LEDGER, "utf-8"));
  const { raised, lowered, moved, gone } = compare(ledger, now);
  const write = args.includes("--accept") || (args.includes("--write") && !raised.length);
  if (write) writeFileSync(LEDGER, `${JSON.stringify(now, null, 2)}\n`);

  for (const x of moved) console.log(`移った: ${x.from}（${x.was}） → ${x.key}（${x.value}）`);
  for (const x of lowered) console.log(`減った: ${x.key} ${x.was} → ${x.value}`);
  for (const x of gone) console.log(`なくなった: ${x.key}（${x.was}）`);
  const values = Object.values(now);
  console.log(`分岐の数が 30 を超える関数 ${values.length}（50 を超える関数 ${values.filter((v) => v > 50).length}）${write ? "。台帳に書いた" : ""}`);
  if (!write && !raised.length && moved.length + lowered.length + gone.length) console.log("台帳を今の値にする: npm run complexity -- --write");
  if (write || !raised.length) return 0;
  console.error("\n分岐の数が増えた関数がある。30 以下（台帳にあるものは台帳の値以下）になるよう関数を分ける。");
  for (const x of raised) {
    const at = functions.find((f) => x.key.startsWith(`${f.file}#${f.name}`) && f.value === x.value);
    console.error(`  ${x.key}: ${x.was === null ? "台帳にない" : x.was} → ${x.value}（${at.file}:${at.line}）`);
  }
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
