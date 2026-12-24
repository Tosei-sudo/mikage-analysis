// 履歴の問いを入力欄へ呼び出す（一覧のクリックと、入力欄の Alt+↑・↓）。:名前 の値と、問いに出る表の読み込み条件も、実行したときのものに。
import { status } from "../../core/esri.js";
import { type Query, placeAt, step } from "../../history/model";
import { parameters } from "../../sql/text";
import * as history from "./history";
import * as st from "./state";

/** 今の入力（SQL か SPARQL の欄）。 */
export function current(lang: Query["lang"]): Query {
  const text = (lang === "sparql" ? st.sparql : st.sql).value;
  const names = lang === "sql" ? parameters(text) : [];
  return { lang, text, values: Object.fromEntries(names.map((n) => [n, st.values.value[n] ?? ""])), conditions: st.conditionsIn(lang, text) };
}

function put(to: Query): void {
  st.mode.value = to.lang;
  (to.lang === "sparql" ? st.sparql : st.sql).value = to.text;
  const names = to.lang === "sql" ? parameters(to.text) : [];
  if (names.length) st.values.value = { ...st.values.value, ...Object.fromEntries(names.map((n) => [n, to.values[n] ?? ""])) };
  // 読み込み条件は表の一覧の中（たたんである）に出るので、変えたら知らせる
  const now = st.conditions.value;
  const changed = st.tablesIn(to.lang, to.text).map((t) => t.name).filter((name) => (now[name] ?? "") !== (to.conditions[name] ?? ""));
  if (changed.length) {
    st.conditions.value = { ...now, ...Object.fromEntries(changed.map((name) => [name, to.conditions[name] ?? ""])) };
    status(`読み込み条件も履歴のとおりに変更: ${changed.join("、")}`);
  }
}

/** 一覧で選んだものを入力欄へ。 */
export function pick(to: Query): void {
  history.places.value = { ...history.places.value, [to.lang]: placeAt(history.places.value[to.lang], current(to.lang), to) };
  put(to);
}

/** 呼び出す前の入力に戻す。 */
export function restore(lang: Query["lang"]): void {
  const at = history.places.value[lang];
  if (!at) return;
  history.places.value = { ...history.places.value, [lang]: null };
  put(at.draft);
}

/** 1 つ前（back）・1 つ後の履歴を入力欄へ。動いたか。 */
export async function move(back: boolean): Promise<boolean> {
  const lang = st.lang.value;
  if (back && !history.items.value.length) await history.load();
  const next = step(history.items.value, history.places.value[lang], current(lang), back);
  if (!next) return false;
  history.places.value = { ...history.places.value, [lang]: next.place };
  put(next.to);
  return true;
}
