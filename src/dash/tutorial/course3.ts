// コース 3「地図と一覧で確かめる」: コース 2 の答え（南港のタンカー）を、地図 → 元の記録 → 一覧で確かめる。
import * as st from "../state";
import { chartOf, clear, click, find, groupName, kindOf, mark, menu, panelEl, panelWindow, picked, strayChart } from "./acts";
import { HARBOR, SHIPS, panelOf, practice } from "./harbor";
import type { Panel } from "../model";
import type { Course } from "./types";

const ports = () => chartOf("港");
const ships = () => chartOf("船の種類");
const acts = () => chartOf("活動");
const chartMap = () => st.layout.peek().panels.find((p) => p.kind === "map" && p.data === HARBOR);
/** 記録の一覧の表（項目なし）。 */
const list = () => st.layout.peek().panels.find((p) => p.kind === "table" && p.data === HARBOR && p.build && !p.build.group);

const southTankers = (): boolean => picked(ports()).join() === "南港" && picked(ships()).join() === "タンカー";
/** 棒を 2 つ押す: 南港（タスク a）→ タンカー（タスク b）。 */
const pickBoth = (a: number, b: number) => (picked(ports()).join() !== "南港" ? mark(a, ports(), ["南港"]) : mark(b, ships(), ["タンカー"]));
const applyBoth = (): void => {
  const [p, s] = [ports(), ships()];
  if (p) st.selectExactly(p, "港", ["南港"]);
  if (s) st.selectExactly(s, "船の種類", ["タンカー"]);
};
function wrongPick(): string {
  const [port, ship] = [picked(ports()), picked(ships())];
  if (port.length && port.join() !== "南港") return `いま選んでいる港は${port.join("・")}。南港の棒を押す`;
  return ship.length && ship.join() !== "タンカー" ? `いま選んでいる船は${ship.join("・")}。タンカーの棒を押す` : "";
}
const add = (p: Panel): void => st.putPanel(p);

export const course3: Course = {
  id: "check",
  no: 3,
  title: "地図と一覧で確かめる",
  hint: "地図と一覧を足し、数のもとになった記録まで開く",
  practice: true,
  steps: [
    {
      title: "確かめることを決める",
      board: () => practice(SHIPS(), "練習: 南港のタンカー", true, true),
      todo: ["左の 2 枚を眺めて、棒グラフでは**分からないこと**を考える"],
      why: [
        "コース 2 の答えは「南港にタンカーが集まっている」。人に伝える前に、本当かどうかを確かめる。",
        "棒グラフで分かるのは「いくつ」。「**どこに**いる？」「**どの記録**のこと？」は、地図と一覧で見る。",
      ],
    },
    {
      title: "地図を置く",
      todo: ["**パネルを追加** ▸ **地図** を選ぶ", "窓はそのまま、下の **反映** を押す"],
      why: ["記録に位置（経度・緯度）の列があれば、地図にできる。列は自動で見つかる。"],
      next: () => panelWindow({ open: 1, kind: "map", fields: [], apply: 2 }),
      done: () => Boolean(chartMap()),
      apply: () => add(panelOf("map", {})),
      learned: ["点 1 つが、記録 1 件。5 つの港のまわりに、点の固まりができた。"],
      more: ["本物の場所？", "東京湾の上に置いた、架空の港。本物の港や船とは関係ない。"],
    },
    {
      title: "南港のタンカーは、どこにいる？",
      todo: ["「港ごとの件数」の**南港**の棒を押す", "続けて「船の種類ごとの件数」の**タンカー**の棒を押す"],
      why: ["グラフで選ぶと、地図の点も同じ条件で変わる。地図だけを見ていては選びにくいものも、棒なら 1 回で選べる。"],
      next: () => pickBoth(1, 2),
      done: southTankers,
      wrong: wrongPick,
      apply: applyBoth,
      learned: [
        "点の多くが、港から離れた**沖の 1 か所**に固まっている。",
        "棒グラフは「いくつ」、地図は「**どこ**」に答える。同じ記録でも、見せ方で分かることが変わる。",
      ],
    },
    {
      title: "数のもとになった記録を開く",
      keep: true,
      todo: ["「船の種類ごとの件数」の右上の **…** を押す", "**選んだものの元の記録を見る** を選ぶ"],
      why: ["グラフの数は、記録を数えたもの。**気になる数は、元の記録まで戻って確かめる**。どのパネルでも同じ操作で開ける。"],
      next: () => (southTankers() ? menu(1, find("button[aria-label$='の操作']", panelEl(ships()) ?? document.createElement("div")), "選択した項目の元の記録を表示", 2) : pickBoth(1, 1)),
      done: () => st.records.peek()?.data === HARBOR,
      wrong: () => (southTankers() ? "" : "選択が外れている。南港とタンカーの棒を、もう一度押してから"),
      apply: () => { const p = ships(); if (p) st.showRecords(p); },
      learned: [
        "数えられていた記録が、1 件ずつ並んだ。窓の上の **46 件**が、さっきの濃い棒の長さ。",
        "撮像日時・場所・活動も、ここで確かめられる。「次へ」を押すと、窓は閉じる。",
      ],
    },
    {
      title: "一覧を画面に置く",
      keep: true,
      todo: ["**パネルを追加** ▸ **表** を選ぶ", "**項目**は「なし（記録の一覧）」のまま、下の **反映** を押す"],
      why: ["何度も確かめるなら、窓を開くより、一覧を画面に置いておくほうが早い。"],
      next: () => panelWindow({ open: 1, kind: "table", fields: [[2, "項目の列", ""]], apply: 2, fix: kindOf("table") }),
      done: () => Boolean(list()),
      wrong: () => { const p = kindOf("table"); return p && !list() ? `「${groupName(p)}」ごとの表ができた。表の「…」▸「編集…」で、項目を「なし（記録の一覧）」に` : ""; },
      apply: () => add(panelOf("table", {})),
      learned: ["選んだまま置いたので、一覧に並ぶのも南港のタンカーだけ。選択を外すと、全部の記録に戻る。"],
    },
    {
      title: "一覧と地図を行き来する",
      keep: true,
      todo: ["一覧の行を、どれか 1 つ押す"],
      why: ["一覧の 1 行と地図の点 1 つは、**同じ記録**。どちらで選んでも、もう片方が付いてくる。"],
      next: () => {
        const r = list() && st.results.peek()[list()!.id]?.answer?.rows[0];
        return r ? mark(1, list(), [String(r[0])]) : null;
      },
      done: () => picked(list()).length > 0,
      learned: ["地図で、その 1 件だけが目立つ。反対に地図の点を押すと、一覧がその記録になる。"],
    },
    {
      title: "腕試し: 南港のタンカーは何をしている？",
      todo: ["「活動ごとの件数」のグラフを作り、南港のタンカーに多い活動を突き止める"],
      why: ["これまでの操作を 2 つ組み合わせる。グラフを 1 枚足して、棒を選ぶだけ。"],
      hint: "グラフの**項目**を「活動」にして **反映**。そのあと、**南港**と**タンカー**の棒を続けて押す",
      next: () => (acts() ? pickBoth(1, 1) : panelWindow({
        open: 1, kind: "chart", fields: [[1, "項目の列", "活動"], [1, "集計", "count"]], apply: 1, fix: strayChart([ports(), ships(), acts()]),
        mine: (p) => p.id === ports()?.id || p.id === ships()?.id,
      })),
      done: () => Boolean(acts()) && southTankers(),
      wrong: () => (acts() ? wrongPick() : strayChart([ports(), ships(), acts()]) ? "項目が「活動」ではないグラフができた。「…」▸「編集…」で直せる" : ""),
      apply: () => { if (!acts()) add(panelOf("chart", { group: "活動" })); applyBoth(); },
      learned: [
        "ほとんどが**停泊**。",
        "「南港の沖に、タンカーが集まって停泊している」。数・場所・元の記録がそろったので、人に伝えられる。",
      ],
    },
    {
      title: "保存して振り返る",
      todo: ["上の **保存** を押す"],
      why: ["グラフ・地図・一覧が連動する 1 画面になった。"],
      next: () => clear(1) ?? click(1, find("#dashSave")),
      done: () => Boolean(st.practice.peek()?.saved),
      apply: () => void st.saveNow(),
      learned: ["完成。練習なので、MIKAGE の表には書き込んでいない。", "次のコース「伝わる見せ方に直す」で、**読みにくい画面**を直す。"],
      points: ["「いくつ」は棒、「いつ」は折れ線、「どこ」は地図", "気になる数は、元の記録まで戻って確かめる", "選んだ結果は、グラフ・地図・一覧が同時に変わる"],
    },
  ],
};
