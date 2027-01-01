// 入力の候補の一覧（動きは control.ts、候補の中身は complete.ts・sparql.ts）。
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { outside } from "@/core/look";
import { fieldLang } from "../../reference/open";
import type { Item, ItemKind } from "./complete";
import { type Shown, accept, at, shorts, shown, watchHints } from "./control";

/** 種類の印と色（入力欄の色分けと同じ色）。 */
const SIGN: Record<ItemKind, [sign: string, name: string, tone: string]> = {
  table: ["表", "表", "text-(--s3)"], column: ["列", "列", "text-primary"], local: ["名", "この SQL で付けた名前", "text-(--s2)"], param: ["変", "変数", "text-(--s5)"], metric: ["指", "指標", "text-(--s2)"],
  join: ["結", "結合", "text-(--s3)"], value: ["値", "値", "text-(--s6)"], function: ["関", "関数", "text-(--s7)"], keyword: ["語", "キーワード", "text-muted-foreground"],
  class: ["種", "種類", "text-(--s3)"], relation: ["係", "関係", "text-(--s3)"], attribute: ["属", "属性", "text-primary"], prefix: ["頭", "接頭辞", "text-muted-foreground"], variable: ["変", "変数", "text-(--s5)"],
};
const WIDTH = 480;
/** 一覧の高さの見込み（下に入らなければ、上に出す）。 */
const HEIGHT = 300;
const ID = "sqlHint";

/** 下に出す 1 行の説明。関数・語は、リファレンスから。 */
function aboutOf(x: Item, lang: "sql" | "sparql"): string {
  const words = x.kind === "function" || x.kind === "keyword" ? shorts.value?.[lang].get(x.text.replace(/[\s(].*$/, "").toUpperCase()) : undefined;
  return words ?? x.about ?? x.note;
}

/** 打った字に当たる所を太く。 */
function Marked({ text, word }: { text: string; word: string }) {
  const i = word ? text.toUpperCase().indexOf(word.toUpperCase()) : -1;
  return i < 0 ? <>{text}</> : <>{text.slice(0, i)}<b className="text-primary">{text.slice(i, i + word.length)}</b>{text.slice(i + word.length)}</>;
}

function Row({ x, i, word }: { x: Item; i: number; word: string }) {
  const [sign, name, tone] = SIGN[x.kind];
  const on = at.value === i;
  return (
    <li id={`${ID}${i}`} role="option" aria-selected={on} data-kind={x.kind} className={cn("flex cursor-pointer items-center gap-2 px-2 py-[3px] text-[13px]", on && "bg-accent text-accent-foreground")}
      onMouseMove={() => { at.value = i; }} onClick={() => accept(i)}>
      <span title={name} className={cn("inline-flex size-[18px] shrink-0 items-center justify-center rounded-sm border border-current text-[10px] leading-none", tone)}>{sign}</span>
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono"><Marked text={x.text} word={word} /></span>
      <span className="ml-auto max-w-[45%] shrink-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">{x.note}</span>
    </li>
  );
}

function List({ area, found, x, y, h }: Shown) {
  const list = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const on = at.value;
  useEffect(() => {
    list.current?.children[on]?.scrollIntoView({ block: "nearest" });
    area.setAttribute("aria-activedescendant", `${ID}${on}`);
  }, [on, found, area]);
  // 窓（Dialog）は外のスクロールを止めるので、ここで受け止める
  useEffect(() => {
    const el = box.current!;
    const keep = (e: Event) => e.stopPropagation();
    el.addEventListener("wheel", keep);
    return () => el.removeEventListener("wheel", keep);
  }, []);
  const left = Math.max(8, Math.min(x - 36, window.innerWidth - WIDTH - 8));
  const below = window.innerHeight - y - h > HEIGHT || y < HEIGHT;
  const word = area.value.slice(found.start, found.end).replace(/^['?$]/, "");
  return (
    <div ref={box} data-keep-dialog className="sqlHints pointer-events-auto fixed z-[70] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-lg"
      style={{ left, width: Math.min(WIDTH, window.innerWidth - 16), ...(below ? { top: y + h + 2 } : { bottom: window.innerHeight - y + 2 }) }} onMouseDown={(e) => e.preventDefault()}>
      <ul ref={list} role="listbox" aria-label="入力の候補" className="max-h-[232px] overflow-auto overscroll-contain py-1">
        {found.items.map((item, i) => <Row key={item.kind + item.text} x={item} i={i} word={word} />)}
      </ul>
      <div className="border-t bg-muted/40 px-2.5 py-1.5 text-xs">
        <div className="hintAbout overflow-hidden text-ellipsis whitespace-nowrap">{aboutOf(found.items[on] ?? found.items[0], fieldLang(area)) || "\u00a0"}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">↑↓ 選択　Tab・Enter 確定　Esc 閉じる　Ctrl+Space 表示</div>
      </div>
    </div>
  );
}

export function SqlHints() {
  useEffect(watchHints, []);
  const now = shown.value;
  return now ? createPortal(<List {...now} />, outside() ?? document.body) : null;
}
