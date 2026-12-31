// コース 5「自分のデータで作成する」: 本物の観測記録で、テンプレート → 選んで見る → 提案 → 自分の問いのグラフ → 題 → 保存 → 共有。
// 練習用のデータは使わない。画面は作り直さず、保存は本物（自分のダッシュボードとして残る。はじめは自分のみ）。
import * as sql from "../../ui/sql/state";
import * as st from "../state";
import { OBS } from "../templates-parts";
import type { Panel } from "../model";
import { chartOf, clear, click, find, findText, kindOf, mark, openWindow, panelWindow, picked, settings } from "./acts";
import type { Act, Course } from "./types";

/** テンプレート「観測の件数」と、そのデータの名前・題（templates.ts）。 */
const TEMPLATE = "observations";
const DATA = "観測記録";
const TITLE = "観測の件数";

/** 手順に入ったときにあったパネル（足したパネルを見分ける）。 */
let had = new Set<string>();
const remember = (): void => { had = new Set(st.layout.peek().panels.map((p) => p.id)); };
const added = (ok: (p: Panel) => boolean = () => true): Panel | undefined => st.layout.peek().panels.find((p) => !had.has(p.id) && ok(p));

const held = (): boolean => Boolean(st.item.peek() && !st.practice.peek() && st.layout.peek().data.some((d) => d.name === DATA));
const column = (role: string): string => st.resolver().col(OBS, role);
const rowsOf = (p: Panel | undefined): number => (p && st.results.peek()[p.id]?.answer?.rows.length) || 0;
/** 種類ごとの棒グラフ（テンプレートのもの）。 */
const kinds = () => chartOf(column("kind"));

/** 「自分の問い」の見本の項目: まだグラフにしていない、値の種類が少なそうな列。 */
function freeColumn(): string {
  const used = new Set(st.layout.peek().panels.map((p) => p.build?.group));
  const columns = st.dataColumns(DATA);
  return ["satellite", "recordedBy", "confidence"].map(column).find((c) => columns.includes(c) && !used.has(c)) ?? columns.find((c) => !used.has(c)) ?? "";
}

/** 期間の中に記録がないとき: 期間を「すべて」に。 */
const widen = (n: number): Act | null => click(n, findText(".dashPeriod button", "すべて"));
const noRows = (): boolean => { const p = kindOf("number"); return Boolean(p && st.results.peek()[p.id]?.answer) && !rowsOf(kinds()); };

export const course5: Course = {
  id: "own",
  no: 5,
  title: "自分のデータで作成する",
  hint: "MIKAGE の実際の観測記録で 1 枚作成し、保存して共有する",
  practice: false,
  why: () => {
    const l = st.listing.value;
    if (!l) return "ダッシュボードの一覧の読み込み待ち";
    if (l.readOnly || !l.ready) return "保存できる画面（MIKAGE の「統合データ分析（ブラウザ）」）で開始可能";
    return sql.tables.value.some((t) => t.kind === OBS) ? "" : "設定ファイルに観測記録の表なし";
  },
  held,
  steps: [
    {
      title: "問いを決める",
      home: true,
      todo: ["知りたいことを 1 つ決める。「**〇〇ごとに、〇〇を数える**」の形にする"],
      why: [
        "ここからは、MIKAGE の**実際の記録**を使用する。読み込むだけのため、記録は変わらない。",
        "問いを決めずに作成を始めると、グラフだけが増えて何の画面か分からなくなる。**問いが先、グラフは後**。",
      ],
      more: ["問いの例", "衛星ごとに、観測記録を数える。記録者ごとに、件数を数える。月ごとに、長さの平均を見る。"],
    },
    {
      title: "テンプレートから始める",
      home: true,
      must: true,
      todo: ["一覧の **テンプレートから** を押す", "**観測の件数** を選択"],
      why: ["白紙から作成する必要はない。近いものを選択して編集する方が早い。テンプレートには、データを読み込む設定も含まれている。"],
      next: () => {
        const w = openWindow();
        if (w?.title === "テンプレートから作る") return click(2, find(`[data-template=${TEMPLATE}]`, w.el));
        return clear(1) ?? click(1, find("#dashTemplates"));
      },
      done: held,
      learned: ["実際の観測記録で、1 画面分のパネルができた。まだ保存していないため、自由に変更できる。"],
    },
    {
      title: "棒を押して、内訳を見る",
      todo: ["「種類ごとの件数」の棒を、どれか 1 つ押す"],
      why: ["コース 2 と同じ。**全体 → 気になる箇所 → その内訳**の順に見る。"],
      more: ["グラフが空の場合", "初期の表示は直近 30 日の記録のみ。上の期間で「すべて」を押すと、すべての記録が対象になる。"],
      next: () => {
        if (noRows()) return widen(1);
        const r = kinds() && st.results.peek()[kinds()!.id]?.answer?.rows.find((x) => x[0] !== null);
        return r ? mark(1, kinds(), [String(r[0])]) : null;
      },
      done: () => picked(kinds()).length > 0,
      wrong: () => (noRows() ? "この期間の記録なし。上の期間で「すべて」を押す" : ""),
      learned: ["数・地図・一覧が、選択した種類のみになった。実際の記録でも、操作は練習と同じ。"],
    },
    {
      title: "提案から 1 枚追加する",
      begin: remember,
      todo: ["上の **データから提案** を押す", "追加するもの**のみ**にチェックを付ける", "**追加** を押す"],
      why: ["データの列をもとに、作成可能なパネルの候補を表示する機能。何を作成すればよいか迷ったときに使用する。"],
      next: () => {
        const first = clear(1, "データから提案");
        if (first) return first;
        const w = openWindow();
        if (!w) return click(1, find("#dashSuggest"));
        const boxes = [...w.el.querySelectorAll<HTMLElement>(".suggestList [role=checkbox]:not([disabled])")];
        const isOn = (x: HTMLElement) => x.getAttribute("aria-checked") === "true";
        const on = boxes.filter(isOn);
        if (on.length === 1) return click(3, find("#suggestApply", w.el));
        // 見本: まだ画面にないものを 1 つ
        const titles = new Set(st.layout.peek().panels.map((p) => p.title));
        const want = boxes.find((x) => !titles.has(x.getAttribute("aria-label") ?? "")) ?? boxes[0];
        return click(2, want && !isOn(want) ? want : on.find((x) => x !== want) ?? null);
      },
      done: () => Boolean(added()),
      learned: ["下に 1 枚追加された。不要なら「…」▸「削除」、誤って追加した場合は上の「元に戻す」（↶）を押す。"],
    },
    {
      title: "自分の問いのグラフを作成する",
      begin: remember,
      todo: ["**パネルを追加** ▸ **グラフ** を選択", "**項目**で、最初に決めた「〇〇ごとに」の列を選択", "下の **反映** を押す"],
      why: ["コース 1 と同じ。**項目** = 何ごとに、**値** = 何を数えるか。日時の列なら「日ごと」「月ごと」も選択できる。"],
      more: ["列の名前が分からない場合", "データの表の列の名前がそのまま並ぶ。迷った場合は 1 つ選択して反映し、違っていれば「編集…」で変更する。"],
      next: () => panelWindow({ open: 1, kind: "chart", fields: [[2, "項目の列", freeColumn()]], apply: 3, mine: (p) => had.has(p.id) }),
      done: () => Boolean(added((p) => p.kind === "chart" && Boolean(p.build?.group))),
      learned: ["自分の問いに答えるグラフができた。題も「…」▸「編集…」で、分かったことに変更しておくとよい。"],
    },
    {
      title: "題を、問いに合わせる",
      todo: ["上の **設定…** を押す", "**題**を、最初に決めた問いが分かる言葉に変更", "「全員の一覧に表示」のチェックを**外す**（完成するまで自分のみ）", "**反映** を押す"],
      why: ["一覧に並ぶのは題のみ。「観測の件数」より、「衛星ごとの観測の件数」の方が、開く前に内容が分かる。"],
      next: () => {
        const w = openWindow();
        const box = w?.title === "ダッシュボードの設定" ? [...w.el.querySelectorAll<HTMLElement>("label.check")].find((x) => x.textContent?.startsWith("全員の一覧に表示"))?.querySelector<HTMLElement>("[role=checkbox]") : null;
        const a = settings(1, [[2, "ダッシュボードの題", `${TITLE}（練習）`]], 4);
        return a?.n === 4 && box?.getAttribute("aria-checked") === "true" ? click(3, box) : a;
      },
      done: () => { const it = st.item.peek(); return Boolean(it && it.title.trim() && it.title.trim() !== TITLE); },
      learned: ["左上の題が変わった。公開の範囲は、保存後に「共有…」でいつでも変更できる。"],
    },
    {
      title: "保存する",
      must: true,
      own: true,
      todo: ["上の **保存** を押す"],
      why: [
        "この手順のみ**実際に保存**する。自分のダッシュボードとして、MIKAGE の表に保存される。",
        "不要になったら、上の「…」▸「削除…」で削除できる。保存しない場合は、この欄の右上の × で中断する。",
      ],
      next: () => clear(1) ?? click(1, find("#dashSave")),
      done: () => Boolean(st.item.peek()?.id) && !st.editing.peek(),
      learned: ["保存が完了した。一覧の「自分の」にも表示されている。開くたびに、その時点の最新の記録で描き直される。"],
    },
    {
      title: "公開の範囲を決める",
      home: true,
      // 続きから: 自分の、最後に保存したものを開く
      board: () => {
        const x = [...(st.listing.peek()?.items ?? [])].filter((it) => it.mine).sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0];
        if (x) void st.open(x.id);
      },
      todo: ["上の **共有…** を押して、共有の画面を開く"],
      why: ["公開の範囲は 3 通り。自分のみ、**選択したチームか人**、全員の一覧。最初は身近な人に公開して、伝わるかどうかを確認するとよい。"],
      next: () => (openWindow() ? null : click(1, find("#dashPeople"))),
      done: () => st.shareOpen.peek(),
      learned: [
        "チームか人を追加すると、相手の一覧に表示される。「編集可能」と「閲覧のみ」を選択できる。まだ公開しない場合は、そのまま閉じてよい。",
        "これで全コース修了。使用中に困ったときは、ヘルプの「ダッシュボードで並べて見る」を参照。",
      ],
      points: ["問いが先、グラフは後", "白紙から作成せず、近いテンプレートを編集する", "最初は自分のみで保存し、身近な人に公開してから範囲を広げる"],
    },
  ],
};
