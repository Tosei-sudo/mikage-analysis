// 書く画面の道具: 見出し・太字・箇条書き・表・写真・観測記録・リンク・枠。表の中では、行と列の道具も出す。
import { type ReactNode, useMemo, useState } from "react";
import { type Editor, useEditorState } from "@tiptap/react";
import { BoldIcon, ChevronDownIcon, ImagePlusIcon, LinkIcon, ListIcon, ListOrderedIcon, MinusIcon, NotebookTextIcon, Redo2Icon, SatelliteIcon, TableIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PickList, type Choice } from "@/components/pick";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { ARTICLE, hrefOf } from "../markdown";
import * as m from "../model";
import { kindName } from "../parts";
import * as st from "../state";
import { session } from "../writing";
import { insertShots } from "./extensions";
import { picking } from "./picking";

function Tool({ label, icon, on, disabled, onClick, children }: { label: string; icon?: ReactNode; on?: boolean; disabled?: boolean; onClick?: () => void; children?: ReactNode }) {
  // （押しても本文の選択が外れないように、マウスの押し下げでは移らない）
  return <Button type="button" variant="ghost" size="sm" title={label} aria-label={label} aria-pressed={on} disabled={disabled} className={cn("text-sm", on && "bg-accent text-primary")} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>{icon}{children}</Button>;
}
const Gap = () => <span aria-hidden className="mx-1 h-5 border-l" />;

/** body: 本文のエディター。active: 今いる方（「ひと目で」か本文。太字だけ両方で使う）。 */
export function Toolbar({ body, active }: { body: Editor; active: Editor }) {
  const now = useEditorState({
    editor: body,
    selector: ({ editor: e }) => ({
      h2: e.isActive("heading", { level: 2 }), h3: e.isActive("heading", { level: 3 }), bullets: e.isActive("bulletList"), numbers: e.isActive("orderedList"), table: e.isActive("table"),
      note: e.isActive("callout", { tone: "note" }), warning: e.isActive("callout", { tone: "warning" }), undo: e.can().undo(), redo: e.can().redo(), link: String(e.getAttributes("link").href ?? ""), text: !e.state.selection.empty,
    }),
  });
  const bold = useEditorState({ editor: active, selector: ({ editor: e }) => e.isActive("bold") });
  const run = () => body.chain().focus();
  const home = st.home.value;
  const level = now.h2 ? "見出し" : now.h3 ? "小さい見出し" : "本文";
  const tone = (value: "note" | "warning") => {
    if (now[value]) run().lift("callout").run();
    else if (now.note || now.warning) run().updateAttributes("callout", { tone: value }).run();
    else run().wrapIn("callout", { tone: value }).run();
  };
  const shots = (ids: string[]) => insertShots(body, ids);
  return (
    <div role="toolbar" aria-label="本文の編集ツール" className="flex flex-wrap items-center gap-0.5 border-b bg-page px-3 py-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="w-28 justify-between text-sm" title="見出しの大きさ" disabled={now.table}>{level}<ChevronDownIcon className="opacity-50" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={(e) => { e.preventDefault(); body.commands.focus(); }}>
          <DropdownMenuItem onSelect={() => run().setParagraph().run()}>本文</DropdownMenuItem>
          <DropdownMenuItem className="font-bold" onSelect={() => run().setHeading({ level: 2 }).run()}>見出し</DropdownMenuItem>
          <DropdownMenuItem className="text-xs font-bold" onSelect={() => run().setHeading({ level: 3 }).run()}>小さい見出し</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tool label="太字（Ctrl+B）" icon={<BoldIcon />} on={bold} onClick={() => active.chain().focus().toggleBold().run()} />
      <Tool label="箇条書き" icon={<ListIcon />} on={now.bullets} disabled={now.table} onClick={() => run().toggleBulletList().run()}>箇条書き</Tool>
      <Tool label="番号付きの箇条書き" icon={<ListOrderedIcon />} on={now.numbers} disabled={now.table} onClick={() => run().toggleOrderedList().run()}>番号</Tool>
      <Gap />
      {now.table ? <TableTools editor={body} /> : <Tool label="表を挿入" icon={<TableIcon />} onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>表</Tool>}
      <Tool label="写真を挿入（貼り付け・ドラッグも可）" icon={<ImagePlusIcon />} disabled={!home?.attachments} onClick={() => picking.file(shots)}>写真</Tool>
      {home?.records ? <Tool label="観測記録の画像を切り抜いて挿入" icon={<SatelliteIcon />} disabled={!home.attachments} onClick={() => picking.records(shots)}>観測記録の実例</Tool> : null}
      <Gap />
      <ArticleLink editor={body} text={now.text} />
      <WebLink editor={body} href={now.link} text={now.text} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className={cn("text-sm", (now.note || now.warning) && "bg-accent text-primary")} disabled={now.table}><TriangleAlertIcon />注意の枠<ChevronDownIcon className="opacity-50" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={(e) => { e.preventDefault(); body.commands.focus(); }}>
          <DropdownMenuItem onSelect={() => tone("warning")}>間違えやすいこと{now.warning ? "（枠を解除）" : ""}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => tone("note")}>知っておくこと{now.note ? "（枠を解除）" : ""}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Tool label="区切り線" icon={<MinusIcon />} disabled={now.table} onClick={() => run().setHorizontalRule().run()} />
      <Gap />
      <Tool label="元に戻す（Ctrl+Z）" icon={<Undo2Icon />} disabled={!now.undo} onClick={() => run().undo().run()} />
      <Tool label="やり直す（Ctrl+Y）" icon={<Redo2Icon />} disabled={!now.redo} onClick={() => run().redo().run()} />
    </div>
  );
}

/** 表の中にいるときの道具。 */
function TableTools({ editor }: { editor: Editor }) {
  const run = () => editor.chain().focus();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="sm" className="bg-accent text-sm text-primary" title="行と列の追加・削除"><TableIcon />表<ChevronDownIcon className="opacity-50" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64" onCloseAutoFocus={(e) => { e.preventDefault(); editor.commands.focus(); }}>
        <DropdownMenuItem onSelect={() => run().addRowBefore().run()}>上に行を追加</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run().addRowAfter().run()}>下に行を追加</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run().addColumnBefore().run()}>左に列を追加</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run().addColumnAfter().run()}>右に列を追加</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => run().deleteRow().run()}>行を削除</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run().deleteColumn().run()}>列を削除</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => run().deleteTable().run()}>表を削除</DropdownMenuItem>
        <DropdownMenuSeparator />
        <Note className="px-2 py-1">列の見出しを分類の名前にすると、その諸元の行を表示</Note>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** ほかの記事へのリンク（選んだ字があればその字に、なければ題名を入れる）。 */
function ArticleLink({ editor, text }: { editor: Editor; text: boolean }) {
  const [open, setOpen] = useState(false);
  const articles = st.shelf.value.articles;
  const own = session.value?.id;
  const choices = useMemo(() => articles.filter((a) => !a.archived && a.id !== own).sort(m.newest).map((a): Choice => ({ value: a.id, label: a.title, words: `${a.id} ${kindName(a.kind)} ${m.aboutWord(a.links)}` })), [articles, own]);
  const put = (id: string) => {
    const href = `${ARTICLE}${id}`;
    if (text) editor.chain().focus().setLink({ href }).run();
    else editor.chain().focus().insertContent([{ type: "text", text: choices.find((c) => c.value === id)?.label ?? id, marks: [{ type: "link", attrs: { href } }] }]).unsetMark("link").run();
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className="text-sm" title="他の記事へのリンク"><NotebookTextIcon />記事へのリンク</Button></PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-1.5" onCloseAutoFocus={(e) => e.preventDefault()}><PickList label="記事" search choices={choices} value={[]} onChange={([id]) => put(id)} /></PopoverContent>
    </Popover>
  );
}
/** Web のページへのリンク。 */
function WebLink({ editor, href, text }: { editor: Editor; href: string; text: boolean }) {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const good = hrefOf(address);
  const put = () => {
    if (!good) return;
    if (href) editor.chain().focus().extendMarkRange("link").setLink({ href: good }).run();
    else if (text) editor.chain().focus().setLink({ href: good }).run();
    else editor.chain().focus().insertContent([{ type: "text", text: address.trim(), marks: [{ type: "link", attrs: { href: good } }] }]).unsetMark("link").run();
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={(on) => { setOpen(on); if (on) setAddress(href.startsWith(ARTICLE) ? "" : href); }}>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className={cn("text-sm", href && "bg-accent text-primary")} title="Web のページへのリンク"><LinkIcon />リンク</Button></PopoverTrigger>
      <PopoverContent align="start" className="flex w-80 flex-col gap-2 p-2.5" onCloseAutoFocus={(e) => e.preventDefault()}>
        <Input aria-label="リンク先" placeholder="https://" value={address} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); put(); } }} />
        {address.trim() && !good ? <Note>https:// か http:// で始まるアドレスを入力</Note> : text || href ? null : <Note>先に文字を選択すると、その文字にリンクを設定</Note>}
        <div className="flex justify-end gap-1.5">
          {href ? <Button variant="outline" size="sm" onClick={() => { editor.chain().focus().extendMarkRange("link").unsetLink().run(); setOpen(false); }}>リンクを解除</Button> : null}
          <Button size="sm" disabled={!good} onClick={put}>リンク</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
