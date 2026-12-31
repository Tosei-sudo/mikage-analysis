// コース 1「はじめてのダッシュボード」: 完成見本 → もとの記録 → 数値・棒・折れ線を 1 枚ずつ → 並べる → 題 → 保存（練習）。
import * as st from "../state";
import { blankPanel } from "../state";
import { chartOf, click, find, findText, groupName, kindOf, mark, menu, clear, panelEl, panelWindow, picked, settings, strayChart } from "./acts";
import { RECORDS, SAMPLE, addDays, addNumber, addPorts, addShips, dayAgo, practice } from "./harbor";
import type { Panel } from "../model";
import type { Act, Course } from "./types";

const START = "題なし（練習）";
const ports = () => chartOf("港");
const days = () => chartOf("撮像日時", "day");
const ships = () => chartOf("船の種類");
const number = () => kindOf("number");

/** パネルの答えの 1 列目が key の行の、2 列目の値（港の件数など）。 */
export function countOf(p: Panel | undefined, key: unknown): number | null {
  const r = p && st.results.peek()[p.id]?.answer?.rows.find((x) => x[0] === key);
  return r ? Number(r[1]) : null;
}

/** 項目を間違えたグラフの助け。 */
function strayText(known: (Panel | undefined)[], want: string): string {
  const p = strayChart(known);
  if (!p) return "";
  const time = p.build?.group === "撮像日時" && p.build.time !== "day";
  return `${time && want === "撮像日時" ? "作成したグラフが日ごとになっていない" : `作成したグラフの項目が「${groupName(p)}」になっている`}。グラフの「…」▸「編集…」で${time && want === "撮像日時" ? "「日ごと」" : `「${want}」`}に変更可能`;
}

/** 上の段（左上の数値から右端まで）がすき間なくそろっているか。 */
export function topRowTidy(): boolean {
  const row = st.layout.peek().panels.filter((p) => !p.dock && p.y === 0);
  return row.length > 1 && row.reduce((n, p) => n + p.w, 0) === 12 && row.every((p) => p.h === row[0].h);
}

/** 右の端をつかんで画面の右端まで広げる。 */
function widen(n: number, p: Panel | undefined): Act | null {
  const el = panelEl(p);
  const grip = el && find("[data-grip=e]", el);
  return p && grip ? { n, el: grip, run: () => st.resize(p.id, { right: 12 }) } : null;
}

export const course1: Course = {
  id: "first",
  no: 1,
  title: "はじめてのダッシュボード",
  hint: "数値・棒・折れ線を 1 枚ずつ作成し、1 画面に並べる",
  practice: true,
  steps: [
    {
      title: "完成見本を見る",
      board: () => practice(SAMPLE(), "見本: 港の様子", false),
      todo: ["左の画面を眺める。この後、同じものを 1 枚ずつ作成"],
      why: [
        "ダッシュボードは、**問い**に答えるための 1 画面。",
        "この見本の問いは「**最近、船が増えた港はどこ？**」。数・棒グラフ・折れ線グラフの 4 枚で、答えにたどり着ける。",
      ],
      more: ["実際の記録？", "練習用に作成した、架空の 5 つの港の記録。どの操作をしても MIKAGE の記録は変わらない。"],
    },
    {
      title: "元の記録を見る",
      board: () => practice(RECORDS(), "練習: 元の記録", false),
      todo: ["表の行を、どれか 1 つ押す"],
      why: [
        "グラフの元になるのは、このような表。**1 行 = 1 件の記録**で、列に「いつ・どこで・何を」が入っている。",
      ],
      next: () => {
        const p = kindOf("table");
        const r = p && st.results.peek()[p.id]?.answer?.rows[0];
        return r ? mark(1, p, [String(r[0])]) : null;
      },
      done: () => picked(kindOf("table")).length > 0,
      learned: [
        "押した 1 行が、船を 1 隻見つけた記録 1 件。同じ形の行が 572 件ある。",
        "572 行を眺めても、多い港や増えた時期は分からない。そのため、**まとめて**表示する。",
      ],
    },
    {
      title: "数値を 1 つ配置する",
      board: () => practice([], START, true),
      todo: ["**パネルを追加** ▸ **数値** を選択", "開いた画面は変更せず、下の **反映** を押す"],
      why: [
        "画面に並べる 1 枚 1 枚を**パネル**と呼ぶ。",
        "最初に配置するのは、全体の規模が分かる数。ここでは記録の**件数**を数える。",
      ],
      next: () => panelWindow({ open: 1, kind: "number", fields: [[2, "集計", "count"]], apply: 2 }),
      done: () => Boolean(number()?.data && number()?.build?.measure === "count"),
      apply: addNumber,
      learned: ["全体で 572 件。最初に全体の数があると、この後の数と比較しやすい。"],
    },
    {
      title: "グラフの編集画面を開く",
      todo: ["**パネルを追加** ▸ **グラフ** を選択"],
      why: [
        "グラフは「**何ごとに**」と「**何を数えるか**」の 2 つで決まる。",
        "例えば「**港**ごとに、記録の**件数**を数える」。言葉で表せれば、グラフにできる。",
      ],
      next: () => panelWindow({ open: 1, kind: "chart", fields: [], apply: 1 }),
      done: () => st.editorPanel.peek()?.kind === "chart" || Boolean(ports()),
      apply: () => { st.editorPanel.value = blankPanel("chart"); },
      learned: ["この画面で、グラフの内容を設定する。画面は開いたまま「次へ」。"],
    },
    {
      title: "港ごとの件数を棒グラフに",
      todo: ["**項目**で「港」を選択", "**値**は「件数」のまま", "下の **反映** を押す"],
      why: [
        "**項目** = 何ごとに（港ごと）",
        "**値** = 何を数えるか（記録の件数）",
      ],
      more: ["他の欄は？", "この手順では変更不要。空欄のままでグラフを作成できる。"],
      next: () => panelWindow({ open: 1, kind: "chart", fields: [[1, "項目の列", "港"], [2, "集計", "count"]], apply: 3, fix: strayChart([ports()]) }),
      done: () => Boolean(ports()),
      wrong: () => strayText([ports()], "港"),
      apply: addPorts,
      learned: ["件数の違いを、棒の長さで比較できるようになった。"],
    },
    {
      title: "最も多い港は？",
      todo: ["グラフを見て、答えだと思う棒を押す"],
      why: ["棒グラフは**比較**のためのグラフ。長さがそのまま件数の多さを表す。"],
      next: () => mark(1, ports(), ["中央港"]),
      done: () => picked(ports()).includes("中央港"),
      wrong: () => {
        const [x] = picked(ports());
        return x === undefined ? "" : `${x}は ${countOf(ports(), x)} 件。より長い棒がある`;
      },
      learned: [
        "最も多いのは、中央港の 194 件。",
        "ただし、これは 56 日分の**合計**。「最近増えたか」は、まだ分からない。",
      ],
    },
    {
      title: "日ごとの推移を折れ線に",
      todo: ["**パネルを追加** ▸ **グラフ** を選択", "**項目**で「撮像日時」を選択", "右隣の「そのまま」を「**日ごと**」に変更", "下の **反映** を押す"],
      why: [
        "日時は、そのままでは 1 件ずつに分かれる。**日ごと**にまとめると、推移が分かる。",
        "日ごとにすると、グラフの形は自動で折れ線になる。",
      ],
      next: () => panelWindow({
        open: 1, kind: "chart", fields: [[2, "項目の列", "撮像日時"], [3, "まとめ方", "day"]], apply: 4, fix: strayChart([ports(), days()]), mine: (p) => p.id === ports()?.id,
      }),
      done: () => Boolean(days()),
      wrong: () => strayText([ports(), days()], "撮像日時"),
      apply: addDays,
      learned: ["1 日ごとの件数が、左（古い日）から右（新しい日）へ並んだ。"],
    },
    {
      title: "増え始めた時期は？",
      todo: ["折れ線の、増え始めたと思う箇所から右端までを、マウスで**なぞる**"],
      why: ["折れ線グラフは**推移**を見るグラフ。1 日ごとの増減より、全体の高さが変わる箇所を探す。"],
      next: () => mark(1, days(), Array.from({ length: 12 }, (_, i) => dayAgo(12 - i))),
      done: () => {
        const from = picked(days()).map(String).sort()[0];
        return Boolean(from && from >= dayAgo(16) && from <= dayAgo(9));
      },
      wrong: () => {
        const from = picked(days()).map(String).sort()[0];
        return !from ? "" : from < dayAgo(16) ? "増える前の日も含まれている。もう少し右から選択" : "その前から増えている。もう少し左から選択";
      },
      learned: [
        "2 週間ほど前までは 1 日 8〜12 件。そこから 11〜17 件に増えた。",
        "合計の棒グラフだけでは分からなかった変化。",
      ],
    },
    {
      title: "腕試し: 船の種類ごとの件数",
      todo: ["「船の種類ごとの件数」のグラフを、自分で 1 枚作成"],
      why: ["ここは案内なし。言葉にすると「**船の種類**ごとに、記録の**件数**を数える」。"],
      hint: "「港ごと」と同じ手順。**項目**で「船の種類」を選択して **反映**",
      next: () => panelWindow({
        open: 1, kind: "chart", fields: [[1, "項目の列", "船の種類"], [1, "集計", "count"]], apply: 1, fix: strayChart([ports(), days(), ships()]),
        mine: (p) => p.id === ports()?.id || p.id === days()?.id,
      }),
      done: () => Boolean(ships()),
      wrong: () => strayText([ports(), days(), ships()], "船の種類"),
      apply: addShips,
      learned: ["最も多いのは貨物船。**項目を変更するだけ**で、同じ記録を別の観点で見られる。"],
    },
    {
      title: "見やすく並べる",
      todo: ["「港ごとの件数」の**右端**をドラッグして、画面の右端まで広げる", "上の **整える** ▸ **高さをそろえる** を選択"],
      why: [
        "人は左上から見る。全体の数や、答えに近いグラフほど**上と左**に配置する。",
        "端と高さがそろっていると、見る順序に迷わない。",
      ],
      next: () => {
        const first = clear(1);
        if (first) return first;
        const p = ports();
        if (p && p.y === 0 && p.x + p.w < 12) return widen(1, p);
        return menu(2, find("#dashArrange"), "高さをそろえる（段ごとに最も高いパネルに合わせる）");
      },
      done: topRowTidy,
      wrong: () => (ports() && ports()!.y > 0 ? "「港ごとの件数」が下の段に移動した。題の部分をドラッグして上の段に戻すか、上の「元に戻す」（↶）を押す" : ""),
      apply: () => {
        const p = ports();
        if (p) st.resize(p.id, { right: 12 });
        st.arrangeNow("heights");
      },
      learned: ["すき間なくそろった。題の部分をドラッグすると、パネルを任意の場所へ移動できる。"],
    },
    {
      title: "題を付ける",
      todo: ["上の **設定…** を押す", "**題**に「港の様子」と入力（他の題でも可）", "**反映** を押す"],
      why: [
        "題は、閲覧者が最初に読む部分。**何が分かる画面か**を書く。",
        "パネルの題は、空欄のままなら「港ごとの件数」のように自動で付く。",
      ],
      next: () => settings(1, [[2, "ダッシュボードの題", "港の様子"]], 3),
      done: () => { const t = st.item.peek()?.title.trim(); return Boolean(t && t !== START); },
      apply: () => st.setItemProps({ title: "港の様子" }),
      learned: ["左上の題が変わった。"],
    },
    {
      title: "保存して振り返る",
      todo: ["上の **保存** を押す"],
      why: ["保存すると編集が終了し、表示用の画面になる。実際の運用では一覧に表示され、いつでも開ける。"],
      next: () => clear(1) ?? click(1, find("#dashSave") ?? findText(".dashBar button", "編集")),
      done: () => Boolean(st.practice.peek()?.saved),
      apply: () => void st.saveNow(),
      learned: [
        "完成。練習のため、MIKAGE の表には書き込んでいない。",
        "次のコース「選択して絞り込む」で、**増えたのはどの港か**を突き止める。",
      ],
      points: ["1 行 = 1 件の記録。まとめて見せるのがグラフ", "項目 = 何ごとに、値 = 何を数えるか", "比較は棒、推移は折れ線"],
    },
  ],
};
