// 記事を書く画面: 上に下書きの様子と公開、道具、真ん中に題名・ひと目で・本文、右に記事の設定。本文のエディターは TipTap。
import { useEffect, useRef, useState } from "react";
import { useComputed, useSignalEffect } from "@preact/signals-react";
import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Problem } from "@/components/app";
import { filesIn } from "../../core/picked-files";
import { clockText, timeText } from "../../core/zone";
import { SpecSheet } from "../Blocks";
import { blocksFrom, docOf, type Json } from "../doc";
import { type Block, blocksOf, runsOf, textOf } from "../markdown";
import * as m from "../model";
import { Band } from "../parts";
import * as st from "../state";
import * as wr from "../writing";
import { ClashDialog, NewerDialog } from "./Compare";
import { bodyExtensions, insertShots, showSpecs, summaryExtensions, visited } from "./extensions";
import { LOOK } from "./look";
import { Panel } from "./Panel";
import { picking, recordsFor } from "./picking";
import { RecordsDialog } from "./Records";
import { Toolbar } from "./Toolbar";

const jsonOf = (editor: Editor): Block[] => blocksFrom(editor.getJSON() as Json);
const pictures = (files: File[]): File[] => files.filter((f) => f.type.startsWith("image/"));

export function WriteView() {
  const session = wr.session.value!;
  const [active, setActive] = useState<Editor | null>(null);
  const body = useBody(session.start, setActive);
  const summary = useSummary(setActive);
  const fileInput = useRef<HTMLInputElement>(null);
  const adding = useRef<(ids: string[]) => void>(() => {});
  useEffect(() => {
    picking.file = (add) => { adding.current = add; fileInput.current?.click(); };
    return () => { recordsFor.value = null; };
  }, []);
  // Ctrl+S: 下書きを今すぐ保存（ブラウザの「ページを保存」は出さない）
  useEffect(() => {
    const save = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void wr.keep(); } };
    window.addEventListener("keydown", save);
    return () => window.removeEventListener("keydown", save);
  }, []);
  if (!body || !summary) return null;
  return (
    <div id="knowledgeWrite" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <Top />
      <Toolbar body={body} active={active ?? body} />
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto bg-background px-8 py-5">
          <div className="mx-auto flex max-w-4xl flex-col gap-4">
            <Notes />
            <Title onEnter={() => { summary.commands.setTextSelection(summary.state.doc.content.size); summary.view.focus(); }} />
            <section aria-label="ひと目で">
              <h2 className="mb-1 text-xs font-semibold text-muted-foreground">ひと目で</h2>
              <div className="border-l-4 border-primary bg-accent/50 px-4 py-2"><EditorContent editor={summary} /></div>
              <Specs />
            </section>
            <EditorContent editor={body} className="min-h-60" />
          </div>
        </div>
        <Panel />
      </div>
      <input ref={fileInput} type="file" accept="image/*" multiple className="hidden" aria-label="写真のファイル" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; adding.current(list.map(wr.addFile)); }} />
      <RecordsDialog />
      <ClashDialog />
    </div>
  );
}

/** 本文のエディター。 */
function useBody(start: string, setActive: (e: Editor) => void): Editor | null {
  const last = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 貼り付け・ドロップの写真（文も入っているとき（Word・Excel からの表など）は、文のほう）。 */
  const drop = (view: unknown, data: DataTransfer | null, at?: number): boolean => {
    const files = pictures(filesIn(data, "写真"));
    if (!files.length || data?.getData("text/plain").trim() || !st.home.peek()?.attachments) return false;
    const e = now.current;
    if (!e || view !== e.view) return false;
    insertShots(e, files.map(wr.addFile), at);
    return true;
  };
  const now = useRef<Editor | null>(null);
  const editor = useEditor({
    extensions: bodyExtensions,
    content: docOf(blocksOf(start)),
    editorProps: {
      attributes: { class: LOOK, "aria-label": "本文", role: "textbox", "aria-multiline": "true" },
      handlePaste: (view, e) => drop(view, e.clipboardData),
      handleDrop: (view, e, _slice, moved) => !moved && drop(view, (e as DragEvent).dataTransfer, view.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY })?.pos),
    },
    onFocus: ({ editor: e }) => { visited.add(e); setActive(e); },
    onUpdate: ({ editor: e }) => {
      // 足しただけの空の段・諸元の行の描き直しは、変更ではない
      const blocks = jsonOf(e);
      const text = textOf(blocks);
      if (text === last.current) return;
      last.current = text;
      wr.touch();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { wr.blocks.value = blocks; }, 200);
    },
  }, []);
  now.current = editor;
  useEffect(() => {
    if (!editor) return;
    last.current = textOf(jsonOf(editor));
    // 本文に入る前に道具で足したものは、終わりに（1 つ目の dispatch で、終わりの空の段ができる）
    editor.view.dispatch(editor.state.tr.setMeta("addToHistory", false));
    editor.commands.setTextSelection(editor.state.doc.content.size);
    wr.editor.blocks = () => jsonOf(editor);
    wr.editor.replace = (blocks) => { editor.commands.setContent(docOf(blocks)); wr.blocks.value = blocks; };
    return () => { clearTimeout(timer.current); wr.editor.blocks = () => []; wr.editor.replace = () => {}; };
  }, [editor]);
  useSignalEffect(() => { const specs = wr.specs.value; if (now.current && !now.current.isDestroyed) showSpecs(now.current, specs); });
  return editor;
}

/** 「ひと目で」のエディター（1 段落、太字だけ。値は本文と同じ書き方の 1 行）。 */
function useSummary(setActive: (e: Editor) => void): Editor | null {
  return useEditor({
    extensions: summaryExtensions,
    content: { type: "doc", content: docOf([{ type: "paragraph", text: runsOf(wr.form.peek().summary) }]).content },
    editorProps: { attributes: { class: LOOK, "aria-label": "ひと目で", role: "textbox" } },
    onFocus: ({ editor }) => setActive(editor),
    onUpdate: ({ editor }) => { const text = textOf(jsonOf(editor)).replace(/\s*\n\s*/g, " "); if (text !== wr.form.peek().summary) wr.set({ summary: text }); },
  }, []);
}

function Title({ onEnter }: { onEnter: () => void }) {
  const title = wr.form.value.title;
  const fresh = useRef(!title);
  return (
    <Textarea aria-label="題名" placeholder="題名（例: コンテナ船と貨物船の見分け方）" autoFocus={fresh.current} maxLength={200} rows={1} value={title} onChange={(e) => wr.set({ title: e.target.value.replace(/\n/g, " ") })}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter(); } }}
      className="field-sizing-content min-h-0 resize-none rounded-none border-0 border-b border-dashed px-0 py-1 text-2xl leading-tight font-bold shadow-none focus-visible:border-primary focus-visible:ring-0 md:text-2xl" />
  );
}

/** 合う表がないときの、諸元の小さな表（読む画面と同じ）。 */
function Specs() {
  const rows = useComputed(() => (m.specTable(wr.blocks.value, wr.specs.value) ? [] : m.specSheet(wr.specs.value)));
  return rows.value.length ? <div className="mt-3" title="分類体系の諸元（分類体系を直すと、ここも変わる）"><SpecSheet rows={rows.value} /></div> : null;
}

/** 差し戻しの理由・ほかの人の版。 */
function Notes() {
  const back = wr.session.value?.sentBack;
  const newer = wr.newer.value;
  const [open, setOpen] = useState(false);
  return (
    <>
      {back ? <Band label="差し戻し" tone="warn">{st.nameOf(back.by)} が差し戻し{back.at === null ? "" : `（${timeText(back.at)}）`}。理由: {back.why}</Band> : null}
      {newer ? <Band label="ほかの人の版" tone="warn" actions={<Button variant="outline" size="sm" onClick={() => setOpen(true)}>違いを見る</Button>}>書いている間に、{st.nameOf(newer.by)} が版 {newer.revision} を公開{newer.at === null ? "" : `（${timeText(newer.at)}）`}</Band> : null}
      {newer && open ? <NewerDialog now={newer} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Top() {
  const k = wr.kept.value;
  const busy = wr.publishing.value;
  const trouble = wr.trouble.value;
  const fresh = !wr.session.value?.before;
  const [closing, setClosing] = useState(false);
  const close = () => { if (k.how === "none" && !wr.unkept()) void wr.leave(); else setClosing(true); };
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-background px-4 py-2">
      <h1 className="text-sm font-bold">{fresh ? "記事を書く" : "記事を編集"}</h1>
      <span role="status" aria-label="下書き" className="text-xs text-muted-foreground">
        {k.how === "failed" ? <span className="text-destructive">下書きの保存に失敗: {k.why} <button type="button" className="underline" onClick={() => void wr.keep()}>もう一度</button></span>
          : k.how === "sending" ? "下書きを保存中" : k.at ? `下書きは自動で保存（${clockText(k.at)}）` : "下書きは自動で保存"}
      </span>
      <span className="flex-1" />
      {trouble ? <Problem role="alert" className="text-sm">{trouble}</Problem> : null}
      <Button variant="outline" disabled={busy} onClick={close}>取消</Button>
      <Button disabled={busy} title={wr.waits.value ? "管理人が承認すると公開" : "すぐに全員へ公開"} onClick={() => void wr.publish()}>{busy ? <Spinner /> : null}{wr.waits.value ? "承認を依頼" : "公開"}</Button>
      {closing ? (
        <Dialog open onOpenChange={setClosing}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>書くのをやめる</DialogTitle><DialogDescription>下書きは本人だけに見え、「自分の下書き」からいつでも続きを書ける</DialogDescription></DialogHeader>
            <DialogFooter>
              <Button variant="ghost" className="text-destructive" onClick={() => { setClosing(false); void wr.throwAway(); }}>下書きを破棄</Button>
              <Button variant="outline" onClick={() => setClosing(false)}>書き続ける</Button>
              <Button onClick={() => { setClosing(false); void wr.leave(); }}>下書きに残して閉じる</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </header>
  );
}
