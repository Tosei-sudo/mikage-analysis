// コース 2「選んで絞り込む」: 棒を押して連動 → 増えた港 → 増えた期間 → 条件の欄・期間・前との比較を付ける。
import * as st from "../state";
import { newSelector, selectorSql } from "../model";
import { chartOf, clear, click, find, findText, kindOf, mark, panelWindow, picked, settings } from "./acts";
import { HARBOR, SAMPLE, dayAgo, panelOf, practice } from "./harbor";
import { RISE_DAYS } from "./harbor-sql";
import type { Course } from "./types";

const ports = () => chartOf("港");
const days = () => chartOf("撮像日時", "day");
const number = () => kindOf("number");
const portPick = () => st.layout.peek().panels.find((p) => p.kind === "selector" && p.selector?.column === "港");

const pickPort = (name: string): void => { const p = ports(); if (p) st.selectExactly(p, "港", [name]); };
/** 編集中にする（作り直すとき）。 */
const editing = (): void => { if (!st.editing.peek()) void st.startEdit(); };

export const course2: Course = {
  id: "narrow",
  no: 2,
  title: "選んで絞り込む",
  hint: "棒を押して原因を探す。条件の欄と期間を付ける",
  practice: true,
  steps: [
    {
      title: "問いを決める",
      board: () => practice(SAMPLE(), "練習: 港の様子", false),
      todo: ["左の 4 枚を眺めて、「**最近、船が増えた港はどこ？**」の答えを予想する"],
      why: [
        "コース 1 で分かったのは 2 つ。合計が最も多いのは中央港。全体は、2 週間ほど前から増えた。",
        "では、**増えたのはどの港**か。合計の棒を見ているだけでは分からない。",
      ],
    },
    {
      title: "棒を押すと、ほかも変わる",
      todo: ["「港ごとの件数」の**中央港**の棒を押す"],
      why: ["同じデータから作ったパネルは**連動**する。1 つ選ぶと、ほかのパネルが「その中身」に変わる。"],
      next: () => mark(1, ports(), ["中央港"]),
      done: () => picked(ports()).includes("中央港"),
      wrong: () => (picked(ports()).length ? `いま選んでいるのは${picked(ports()).join("・")}。中央港の棒を押す` : ""),
      apply: () => pickPort("中央港"),
      learned: ["数は 194 件に、折れ線と船の種類も中央港の分だけに変わった。**薄い色は全体**。"],
    },
    {
      title: "選択を外して、全体に戻す",
      keep: true,
      todo: ["上の「選択中」の右にある **すべて解除** を押す"],
      why: ["絞り込んだままだと、全体の数と見間違える。上の「選択中」に今の絞り込みが出るので、見終わったら外す。"],
      next: () => clear(1) ?? click(1, findText(".dashLink button", "すべて解除")),
      done: () => !st.selections.peek().length,
      apply: () => st.clearSelection(),
      learned: ["全体に戻った。同じ棒をもう一度押すか、**Esc** キーでも外せる。"],
    },
    {
      title: "増えた港を探す",
      todo: ["棒を 1 つずつ押して、折れ線の**右の端**を見比べる", "急に増えている港を見つけたら、選んだまま「次へ」"],
      why: ["**全体 → 気になる所 → その中身**の順に見ると、原因にたどり着きやすい。"],
      next: () => mark(1, ports(), ["南港"]),
      done: () => { const x = picked(ports()); return x.length === 1 && x[0] === "南港"; },
      wrong: () => { const x = picked(ports()); return x.length ? `${x.join("・")}は、ずっと同じくらい。増えていない` : ""; },
      apply: () => pickPort("南港"),
      learned: [
        "南港だけ、2 週間ほど前から急に増えている。",
        "合計が最も多いのは中央港。でも**増えたのは南港**。合計の棒だけを見ていると気づけない。",
      ],
    },
    {
      title: "増えた期間の中身を見る",
      keep: true,
      todo: ["「日ごとの件数」の、増えている所を左から右の端まで**なぞる**"],
      why: ["選択は**重ねられる**。港で絞ったうえに期間で絞ると、「南港の、増えた分」だけが残る。"],
      next: () => (picked(ports()).includes("南港") ? mark(1, days(), Array.from({ length: RISE_DAYS }, (_, i) => dayAgo(RISE_DAYS - i))) : mark(1, ports(), ["南港"])),
      done: () => {
        const x = picked(days()).map(String).sort();
        return x.length >= 5 && x[0] >= dayAgo(18) && picked(ports()).includes("南港");
      },
      wrong: () => {
        const x = picked(days()).map(String).sort();
        if (!picked(ports()).includes("南港")) return "南港の選択が外れている。もう一度、南港の棒を押してから";
        return !x.length ? "" : x[0] < dayAgo(18) ? "増える前の日も入っている。もう少し右から" : "もう少し広く、右の端まで";
      },
      learned: [
        "「船の種類ごとの件数」を見ると、増えた分の多くは**タンカー**。",
        "「2 週間ほど前から、南港にタンカーが集まっている」。これが、はじめの問いの答え。",
      ],
    },
    {
      title: "港を選ぶ欄を付ける",
      todo: ["上の **編集** を押す", "**パネルを追加** ▸ **条件** を選ぶ", "**列**で「港」を選ぶ", "**置くところ**を「上の欄」にする", "下の **反映** を押す"],
      why: ["棒を押せることに、見る人が気づくとは限らない。**選ぶ欄**が上に出ていれば、誰でも絞り込める。"],
      next: () => (st.editing.peek()
        ? panelWindow({ open: 2, kind: "selector", fields: [[3, "条件の列", "港"], [4, "配置場所", "top"]], apply: 5, fix: st.layout.peek().panels.find((p) => p.kind === "selector" && p.selector?.column !== "港") })
        : clear(1) ?? click(1, find("#dashEdit"))),
      done: () => Boolean(portPick()),
      wrong: () => { const p = kindOf("selector"); return p && !portPick() ? `「${p.selector?.column || "列なし"}」を選ぶ欄ができた。「…」▸「編集…」で、列を「港」に` : ""; },
      apply: () => {
        editing();
        const selector = { ...newSelector(), column: "港" };
        st.putPanel({ ...panelOf("selector", {}), build: null, title: "港", dock: "top", selector, text: selectorSql(HARBOR, selector) });
      },
      learned: ["上に「港」の欄が付いた。選ぶと、棒を押したときと同じように全体が絞られる。"],
    },
    {
      title: "期間を切り替えられるようにする",
      todo: ["上の **設定…** を押す", "**期間の切り替え**を「表示（初期値は30 日）」にする", "**反映** を押す"],
      why: ["「最近」を見る画面は、期間を決めておくと、毎日開いても同じ見方ができる。"],
      next: () => settings(1, [[2, "期間の切り替え", "30d"]], 3),
      done: () => Boolean(st.layout.peek().period),
      apply: () => { editing(); st.setLayoutProps({ period: "30d" }); },
      learned: ["上に期間のボタンが付いた。「すべて」や「7 日」も押して、数の変わり方を確かめられる。"],
    },
    {
      title: "腕試し: 前の期間と比べる",
      todo: ["数値「記録の数」に、**前の期間との増減**を出す"],
      why: ["数が 1 つだけでは、多いのか少ないのか決められない。**比べる相手**があって、はじめて意味が分かる。"],
      hint: "「記録の数」の「…」▸「編集…」を開き、**前と比べる**を「前の期間と」にして **反映**",
      next: () => { const p = number(); return p ? panelWindow({ open: 1, kind: "number", fields: [[1, "前の期間と比較", "prev"]], apply: 1, fix: p, mine: (x) => x.id !== p.id }) : null; },
      done: () => Boolean(number()?.compare),
      apply: () => { const p = number(); if (p) st.putPanel({ ...p, compare: "prev" }); },
      learned: ["前の 30 日と比べた増減が、数の下に出た。増えたのか減ったのかが、ひと目で分かる。"],
    },
    {
      title: "保存して振り返る",
      todo: ["上の **保存** を押す"],
      why: ["選ぶ欄と期間の付いた、使える 1 画面になった。"],
      next: () => clear(1) ?? click(1, find("#dashSave")),
      done: () => Boolean(st.practice.peek()?.saved),
      apply: () => void st.saveNow(),
      learned: [
        "完成。練習なので、MIKAGE の表には書き込んでいない。",
      ],
      points: ["全体 → 気になる所 → その中身の順に見る", "合計が多い所と、増えた所は別", "数は、比べる相手があって意味を持つ"],
    },
  ],
};
