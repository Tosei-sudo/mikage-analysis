// 保存した検索: 左の欄の一覧（SavedSearches。件数つき、押すと出す）と、条件の並びの右の「検索を保存」（SaveSearch）。
import { useState } from "react";
import { BookmarkIcon, EllipsisIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Check, Note } from "@/components/app";
import type { Setting } from "../api";
import { fail, say } from "../more/base";
import { SideHead, SideRow } from "../list/Sidebar";
import { ActDialog } from "../more/parts";
import { deleteSetting, saveSetting } from "../settings/draft";
import * as st from "../state";
import { countOf, mayEdit, readSearch, same, sameSearch, searchesFor } from "./searches";

const listNow = (): Setting[] => searchesFor(st.home.value?.settings ?? [], st.project.value, st.me());
const searchNow = () => readSearch(st.searchNow());

export function SavedSearches() {
  const [naming, setNaming] = useState<Setting | null>(null);
  const [dropping, setDropping] = useState<Setting | null>(null);
  const list = listNow();
  if (!list.length) return null;
  const now = searchNow();
  const here = st.screen.value === "list" || st.screen.value === "board";
  const change = (s: Setting, what: string, set: Parameters<typeof saveSetting>[3]) => void saveSetting(s.project, "SEARCH", s, set).then(() => say(`検索「${s.name}」を${what}`), (e) => fail("検索の保存", e));
  return (
    <section aria-label="保存した検索" className="pt-3">
      <SideHead>保存した検索</SideHead>
      {list.map((s) => {
        const v = readSearch(s.body);
        const on = here && sameSearch(v, now);
        const title = `${s.name}${s.shared ? `（${same(s.owner, st.me()) ? "全員に公開中" : `${st.nameOf(s.owner)}が公開`}）` : ""}`;
        return (
          <SideRow key={s.id} label={s.name} title={title} count={countOf(v, st.inProject.value, st.eye.value)} on={on} onClick={() => st.applySearch(s.body)}>
            {mayEdit(s, st.me(), st.projectOf(s.project), st.home.value?.developer === true) ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" className="-ml-1.5 w-0 overflow-hidden px-0 opacity-0 group-hover:ml-0 group-hover:w-6 group-hover:opacity-100 focus-visible:ml-0 focus-visible:w-6 focus-visible:opacity-100 data-[state=open]:ml-0 data-[state=open]:w-6 data-[state=open]:opacity-100" aria-label={`検索「${s.name}」の操作`}><EllipsisIcon /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem disabled={on} onSelect={() => change(s, "今の条件で上書き", { body: st.searchNow() })}>今の条件で上書き</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setNaming(s)}>名前を変更…</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => change(s, s.shared ? "自分だけに変更" : "全員に公開", { shared: !s.shared })}>{s.shared ? "自分だけにする" : "全員に公開"}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDropping(s)}>削除…</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </SideRow>
        );
      })}
      {naming ? <NameDialog search={naming} onClose={() => setNaming(null)} /> : null}
      {dropping ? <ActDialog title={`検索「${dropping.name}」を削除`} about={dropping.shared ? "全員の画面から消える（チケットは残る）" : "チケットは残る"} action="削除" danger act={() => deleteSetting(dropping)} onClose={() => setDropping(null)} /> : null}
    </section>
  );
}

function NameDialog({ search: s, onClose }: { search: Setting; onClose: () => void }) {
  const [name, setName] = useState(s.name);
  return (
    <ActDialog title="検索の名前を変更" action="変更" ready={Boolean(name.trim())} act={() => saveSetting(s.project, "SEARCH", s, { name: name.trim() })} onClose={onClose}>
      <Input autoFocus aria-label="検索の名前" value={name} onChange={(e) => setName(e.target.value)} />
    </ActDialog>
  );
}

export function SaveSearch() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [every, setEvery] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = searchNow();
  const list = listNow();
  const project = st.project.value;
  const at = every ? "" : project;
  const saved = list.find((s) => sameSearch(readSearch(s.body), now));
  // 同じ名前の自分の検索があれば、上書き
  const old = list.find((s) => s.project === at && s.name === name.trim() && same(s.owner, st.me()));
  // 状態・種類・部品・計画は、プロジェクトごとの選択肢
  const ofProject = Object.entries(now.filter).some(([k, v]) => ["state", "kind", "part", "sprint", "release"].includes(k) && v.some((x) => !x.startsWith("@")));
  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await saveSetting(at, "SEARCH", old, { name: name.trim(), body: st.searchNow(), shared });
      say(`検索「${name.trim()}」を保存`);
      setOpen(false);
    } catch (e) {
      fail("検索の保存", e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (v) { setName(""); setShared(false); setEvery(!project); } }}>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" disabled={Boolean(saved)} title={saved ? `検索「${saved.name}」として保存済み` : "今の条件・並び・言葉を、名前を付けて保存"}><BookmarkIcon />検索を保存</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <form className="flex flex-col gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Input autoFocus aria-label="検索の名前" placeholder="検索の名前" value={name} onChange={(e) => setName(e.target.value)} />
          <Check checked={shared} onChange={setShared}>全員に公開</Check>
          {project ? <Check checked={every} disabled={ofProject} onChange={setEvery} title={ofProject ? "状態・種類などの条件は、このプロジェクトだけのもの" : undefined}>ほかのプロジェクトでも使う</Check> : null}
          {old ? <Note>同じ名前の検索に上書き</Note> : null}
          <div className="flex justify-end gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>取消</Button>
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>{busy ? <Spinner /> : null}{old ? "上書き" : "保存"}</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
