// 画面「ナレッジ」（tsudo 2026-12-30。設計は QGIS_SKYWATCH の docs/features/knowledge.md）: 見分け方・判読の要領・ルールの記事を探す・読む・書く。
// 左に種類・分類・手入れ、真ん中に一覧、右に記事。書く画面（write/）はエディター（TipTap）を読むので、書くときに読む部品。
import { useEffect } from "react";
import { computed, useSignalEffect } from "@preact/signals-react";
import { PencilLineIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Notice } from "@/components/app";
import { later } from "@/ui/later";
import { highest } from "../core/classification";
import { knowledgeLevel } from "./level-now";
import { floorOf, levelOf, levelOfAll } from "./levels";
import { List, linkOf } from "./List";
import { AskDialog } from "./parts";
import { Reader } from "./Reader";
import { Side } from "./Side";
import * as st from "./state";
import { LateDialog } from "./Versions";
import * as wr from "./writing";

const WriteView = later(() => import("./write/WriteView").then((x) => x.WriteView));

/** 今の画面に出ている記事の区分（帯のため）: 書いているものは、その記事と載せた写真。ほかは、一覧の記事と開いている記事。 */
const levelNow = computed(() => {
  if (wr.session.value) return highest([levelOf(wr.form.value), levelOf({ level: floorOf(wr.shots.value.map((id) => wr.pics.value.get(id)?.figure?.level ?? "")) })]);
  const w = st.whole.value;
  return levelOfAll([...st.hits.value.map((h) => h.a), ...(w?.article ? [w.article] : []), ...(w?.waiting ?? []), ...(w?.mine ? [w.mine] : [])]);
});

export function KnowledgeView() {
  useSignalEffect(() => { knowledgeLevel.value = levelNow.value; });
  useEffect(() => {
    st.watch();
    void st.open();
    window.addEventListener("hashchange", st.readHash);
    return () => window.removeEventListener("hashchange", st.readHash);
  }, []);
  const problem = st.problem.value;
  if (!st.home.value) {
    return problem ? (
      <div className="m-auto flex max-w-lg flex-col items-center gap-3 p-4">
        <Notice tone="bad">{problem}</Notice>
        <Button variant="outline" onClick={() => void st.open()}>再試行</Button>
      </div>
    ) : <div className="m-auto p-4"><Spinner /></div>;
  }
  return (
    <div id="knowledgeRoot" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {wr.session.value ? <WriteView key={wr.session.value.id} /> : (
        <>
          <TopBar />
          <div className="flex min-h-0 min-w-0 flex-1"><Side /><List /><Reader /></div>
        </>
      )}
      <LateDialog />
      <AskDialog />
    </div>
  );
}

function TopBar() {
  const q = st.query.value;
  const w = st.where.value;
  const go = () => {
    // 1 件に絞れたか、記事の ID なら、Enter で開く
    const only = st.hits.value.length === 1 || /^\s*KN-/i.test(q) ? st.hits.value[0] : undefined;
    if (only) void st.openArticle(only.a.id);
  };
  return (
    <div role="toolbar" aria-label="ナレッジ" className="flex items-center gap-2 border-b bg-background px-3 py-2">
      <div className="relative w-[34rem] min-w-40 shrink">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
        <Input type="text" role="searchbox" aria-label="記事の検索" placeholder="言葉・分類・艦名で検索（別名も可）" title="題名・ひと目で・本文・分類と個体の名前と別名・記事の ID から検索。空白で区切ると、すべての語を含む記事"
          className="px-8" value={q} onChange={(e) => st.setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) go(); if (e.key === "Escape" && q) { e.stopPropagation(); st.setQuery(""); } }} />
        {q ? <button type="button" aria-label="検索をクリア" className="absolute top-2 right-2 text-muted-foreground hover:text-foreground" onClick={() => st.setQuery("")}><XIcon className="size-4" /></button> : null}
      </div>
      <span className="flex-1" />
      <Button onClick={() => wr.startNew({ ...(w.kind ? { kind: w.kind } : {}), links: linkOf(st.tree.value.by.get(w.at)) })}><PencilLineIcon />記事を作成</Button>
    </div>
  );
}
