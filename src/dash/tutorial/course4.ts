// コース 4「伝わる見せ方に改善する」: 中身は正しいのに読みにくい画面を、グラフの種類・色・題・並べ方で直す。
import * as st from "../state";
import { chartOf, clear, click, find, kindOf, menu, panelEl, panelWindow } from "./acts";
import { topRowTidy } from "./course1";
import { POOR, practice } from "./harbor";
import type { Panel } from "../model";
import type { Act, Course } from "./types";

const ports = () => chartOf("港");
const days = () => chartOf("撮像日時", "day");
const ships = () => chartOf("船の種類");
const number = () => kindOf("number");
const shape = (p: Panel | undefined): string => p?.chart?.kind ?? "";
/** 仮の題（「グラフ 1」）でも空でもない題が付いているか。 */
const named = (p: Panel | undefined): boolean => Boolean(p && p.title.trim().length >= 4 && !/^グラフ\s*[0-9０-９]*$/.test(p.title.trim()));
/** ほかのパネルの窓が開いていたら閉じる（直すのは p）。 */
const edit = (p: Panel | undefined, fields: [number, string, string][], apply: number, open = 1): Act | null => (p ? panelWindow({ open, kind: "chart", fields, apply, fix: p, mine: (x) => x.id !== p.id }) : null);
const chart = (p: Panel | undefined, kind: "bar" | "line", title = ""): void => {
  if (p?.chart) st.putPanel({ ...p, chart: { ...p.chart, kind }, ...(title ? { title } : {}) });
};

const TITLES = { days: "2 週間ほど前から船が増えた", ports: "最も多いのは中央港" };

/** 「記録の数」を左上に置いたか。 */
const atTop = (): boolean => { const p = number(); return Boolean(p && p.x === 0 && p.y === 0); };
const toTop = (): void => { const p = number(); if (p) st.place(p.id, { x: 0, y: 0, w: p.w, h: p.h }); };

export const course4: Course = {
  id: "show",
  no: 4,
  title: "伝わる見せ方に改善する",
  hint: "読みにくい画面を、グラフの種類・色・題・並べ方を変えて改善する",
  practice: true,
  steps: [
    {
      title: "読みにくい箇所を探す",
      board: () => practice(POOR(), "練習: 見せ方の改善", true),
      todo: ["左の 4 枚を眺めて、**読みにくい箇所**を 3 つ探す"],
      why: [
        "使用している記録も数も、コース 1 と同じで正しい。それでも、何を伝える画面なのかが分からない。",
        "閲覧者が迷う原因は、**グラフの種類・色・題・並べ方**のいずれか。1 つずつ改善する。",
      ],
    },
    {
      title: "円グラフを棒グラフに",
      todo: ["「グラフ 1」の **…** ▸ **編集…** を開く", "**グラフ**を「棒」に変更", "下の **反映** を押す"],
      why: ["円は、角度のわずかな違いを見分けにくい。**比較には棒**。長さの違いは、ひと目で分かる。"],
      more: ["円グラフを使用するのは？", "「全体の半分を超えた」のように、2〜3 個に分けた割合を示すとき。"],
      next: () => edit(ports(), [[2, "グラフの形", "bar"]], 3),
      done: () => shape(ports()) === "bar",
      apply: () => chart(ports(), "bar"),
      learned: ["東港と南港の差も、長さで分かるようになった。多い順に並ぶため、順位も分かる。"],
    },
    {
      title: "不要な色を外す",
      todo: ["「グラフ 2」の **…** ▸ **編集…** を開く", "グラフの右の「船の種類」を「**色分けなし**」に変更", "下の **反映** を押す"],
      why: [
        "このグラフで伝えたいのは「1 日の件数が増えた」こと。船の種類の 5 色は、その変化を見えにくくする。",
        "色は、**意味がある場合のみ**使用する。",
      ],
      next: () => edit(days(), [[2, "色分け", ""]], 3),
      done: () => Boolean(days() && !days()!.build?.split),
      // text: "" で、SQL と色分けを作り直す（残っていると putPanel は前の SQL のまま）
      apply: () => { const p = days(); if (p?.build) st.putPanel({ ...p, text: "", build: { ...p.build, split: "" } }); },
      learned: ["1 色になり、右側が高いことに気づきやすくなった。"],
    },
    {
      title: "推移は折れ線に",
      todo: ["同じ「グラフ 2」の **…** ▸ **編集…** を開く", "**グラフ**を「折れ線」に変更", "下の **反映** を押す"],
      why: ["日付のように**連続するもの**は、線で結ぶと流れが分かる。棒が 56 本並ぶと、1 本ずつの値に目が向く。"],
      next: () => edit(days(), [[2, "グラフの形", "line"]], 3),
      done: () => shape(days()) === "line",
      apply: () => chart(days(), "line"),
      learned: ["いつ増えたかが、線の高さで分かる。"],
    },
    {
      title: "題に、分かったことを書く",
      todo: [
        "「グラフ 2」の **…** ▸ **編集…** を開き、**題**に、見て分かったことを書いて **反映** を押す（例: 2 週間ほど前から船が増えた）",
        "「グラフ 1」にも、同様に題を付ける（例: 最も多いのは中央港）",
      ],
      why: ["「グラフ 2」という題では、何を示すグラフか分からない。題が**答え**になっていれば、グラフを見慣れていない人にも伝わる。"],
      next: () => (named(days()) ? edit(ports(), [[2, "題", TITLES.ports]], 2, 2) : edit(days(), [[1, "題", TITLES.days]], 1)),
      done: () => named(days()) && named(ports()),
      wrong: () => ([days(), ports()].some((p) => p && !named(p) && !/^グラフ [12]$/.test(p.title.trim())) ? "題が短い。「いつ・何が・どうなった」まで書くと伝わる" : ""),
      apply: () => {
        for (const [p, title] of [[days(), TITLES.days], [ports(), TITLES.ports]] as const) if (p && !named(p)) st.putPanel({ ...p, title });
      },
      learned: ["題を読んでから線を見ると、注目する箇所がすぐ分かる。"],
    },
    {
      title: "重要なものを左上に",
      todo: ["右下の「記録の数」の題の部分をドラッグして、画面の**左上**まで移動", "上の **整える** ▸ **幅をそろえる** を選択"],
      why: ["人は左上から見る。最初に全体の数があると、他のグラフの規模も把握しやすい。"],
      next: () => {
        const first = clear(1);
        if (first) return first;
        if (atTop()) return menu(2, find("#dashArrange"), "幅をそろえる（段ごとに等分）");
        const el = number() && find("header", panelEl(number()) ?? document.createElement("div"));
        return el ? { n: 1, el, run: toTop } : null;
      },
      done: () => atTop() && topRowTidy(),
      wrong: () => { const p = number(); return p && p.y === 0 && p.x > 0 ? "上の段には移動済み。続けて左端まで移動" : ""; },
      apply: () => { toTop(); st.arrangeNow("widths"); },
      learned: ["左上の全体の数から、順に読めるようになった。移動でできたすき間も、「整える」で一度にそろう。"],
    },
    {
      title: "腕試し: 残りの 1 枚を改善する",
      todo: ["「グラフ 3」を、**船の種類を比較しやすいグラフ**に変更し、伝わる題を付ける"],
      why: ["ここまでの改善方法から、自分で選んで使用する。比較か、推移か。題を読むだけで伝わるか。"],
      hint: "「グラフ 3」の「…」▸「編集…」を開き、**グラフ**を「棒」に、**題**を「最も多いのは貨物船」のように変更して **反映**",
      next: () => edit(ships(), [[1, "グラフの形", "bar"], [1, "題", "最も多いのは貨物船"]], 1),
      done: () => shape(ships()) === "bar" && named(ships()),
      wrong: () => {
        const p = ships();
        if (!p || (shape(p) === "pie" && !named(p))) return "";
        return shape(p) !== "bar" ? "種類どうしの比較なら、形は「棒」" : "形は棒に変更済み。次は題を、分かったことに変更";
      },
      apply: () => chart(ships(), "bar", "最も多いのは貨物船"),
      learned: ["比較のための棒と、答えになる題。どのパネルも、ひと目で伝わる形になった。"],
    },
    {
      title: "保存して振り返る",
      todo: ["上の **保存** を押す"],
      why: ["記録も数も変更していない。変更したのは**見せ方**のみ。"],
      next: () => clear(1) ?? click(1, find("#dashSave")),
      done: () => Boolean(st.practice.peek()?.saved),
      apply: () => void st.saveNow(),
      learned: ["完成。練習のため、MIKAGE の表には書き込んでいない。", "次のコース「自分のデータで作成する」で、**実際の記録**を使用して 1 枚作成する。"],
      points: ["比較は棒、推移は折れ線。円は 2〜3 個の割合のみ", "色は、意味がある場合のみ", "題には、見て分かったことを書く", "重要なものほど左上に"],
    },
  ],
};
