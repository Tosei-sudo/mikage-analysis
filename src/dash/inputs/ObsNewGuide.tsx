// 入力「観測記録の作成」の「見分け方 n」: 選んだ分類（と個体）のナレッジの記事を、フォームの横の窓で読む。
// 設定ファイルに knowledge があるときだけ。記事を読めないときは出さない（記録の邪魔をしない）。
import { useEffect, useState } from "react";
import { BookOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { later } from "@/ui/later";
import { part } from "../../core/parts";
import type { Home, Near } from "../../knowledge/api";
import { knowledgeOn } from "../../ui/graph/state";

const GuideWindow = later(() => import("../../knowledge/GuideWindow").then((m) => m.GuideWindow));
const api = () => part(() => import("../../knowledge/api"));

/** 名前から個体の ID を探すための分類体系（個体を入れたときに 1 度だけ読む）。 */
let home: Promise<Home> | null = null;
async function memberOf(kind: string, name: string): Promise<string> {
  if (!name) return "";
  const { call } = await api();
  home ??= call<Home>("home").catch((e: Error) => { home = null; throw e; });
  return (await home).classes.find((c) => c.path.join(" > ") === kind)?.members.find((x) => x.name === name)?.id ?? "";
}

export function Guide({ kind, name }: { kind: string; name: string }) {
  const on = knowledgeOn.value;
  const [got, setGot] = useState<{ kind: string; articles: Near[] }>({ kind: "", articles: [] });
  const [open, setOpen] = useState<{ left: boolean } | null>(null);
  useEffect(() => {
    if (!on || !kind) return;
    let live = true;
    // 分類を選んでいる途中・名前を打っている途中では聞かない
    const wait = setTimeout(() => void (async () => {
      const { ask, call } = await api();
      const { articles } = await call<{ articles: Near[] }>(ask("for", { kind, member: await memberOf(kind, name.trim()) }));
      if (live) setGot({ kind, articles });
    })().catch(() => { if (live) setGot({ kind, articles: [] }); }), 300);
    return () => { live = false; clearTimeout(wait); };
  }, [on, kind, name]);
  const list = got.kind === kind ? got.articles : [];
  if (!on || !list.length) return null;
  return (
    <>
      <Button type="button" size="xs" variant="outline" className="obsNewGuide" title={list.slice(0, 5).map((a) => a.title).join("\n")} aria-expanded={Boolean(open)}
        onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setOpen(open ? null : { left: b.left + b.width / 2 > window.innerWidth / 2 }); }}><BookOpenIcon />見分け方 {list.length}</Button>
      {open ? <GuideWindow key={list.map((a) => a.id).join()} articles={list} left={open.left} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
