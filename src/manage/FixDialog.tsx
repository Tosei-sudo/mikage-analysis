// 点検で見つけた行を直す前に確かめる窓: 何を何件どう直すか、付け替える先（分類の木・登録の検索・その行の分類）、理由。
import { useEffect, useState, type ReactNode } from "react";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice, Problem } from "@/components/app";
import * as api from "./check-api";
import type { Choice } from "./check-api";
import * as c from "./check";
import * as m from "./model";
import { Part } from "./parts";
import * as st from "./state";

const REASON = 500;
/** 出す分類の数。 */
const FIRST = 200;

/** 直し方ごとの、すること。 */
const DOES: Record<string, string> = {
  align: "名前と ID を、現在の登録に合わせる", point: "選択したものに付け替え", clear: "参照している欄を空にする", remove: "紐付けの行を削除", number: "空の行に、次の番号の ID を付与",
};

export function FixDialog() {
  const a = c.asking.value;
  return a ? <Ask key={`${a.item.key} ${a.fix.how} ${a.rows?.map((r) => r.id).join()}`} a={a} /> : null;
}

function Ask({ a }: { a: c.Asking }) {
  const [to, setTo] = useState<Choice | null>(null);
  const [reason, setReason] = useState("");
  const { item, fix, rows } = a;
  const count = rows ? rows.reduce((n, r) => n + r.count, 0) : item.rows;
  const split = item.key.startsWith("split:");
  const does = split && fix.how === "align" ? "記録が最も多い大分類にそろえる（同数の場合は、記録が新しい方）" : split ? "この対象物の記録を、選択した分類に変更" : DOES[fix.how] ?? fix.label;
  const close = () => { c.asking.value = null; };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{fix.label}: {item.label}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-1">
              <span className="text-foreground">{item.table} {m.count(count)} 件（{rows ? words(rows.map((r) => r.what)) : `すべての ${m.count(item.lines)} 行`}）</span>
              <span>{does}</span>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-0.5">
          {fix.pick === "class" ? <Part title="付け替える先の分類"><Classes to={to} onPick={setTo} /></Part>
            : fix.pick === "item" ? <Part title="付け替える先"><Items item={item.key} to={to} onPick={setTo} /></Part>
              : fix.pick === "line" ? <Part title="残す分類"><Radios label="残す分類" list={rows?.[0]?.choices ?? []} to={to} onPick={setTo} /></Part> : null}
          <Part title="理由">
            <Input aria-label="理由" maxLength={REASON} placeholder="任意（変更の記録に残る）" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Part>
          {fix.undo ? <Note>後から元に戻すことが可能</Note> : <Notice tone="warn">付与した ID は取り消し不可（他の表から参照されている可能性があるため）</Notice>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="btnFix" disabled={st.busy.value || (Boolean(fix.pick) && !to)} onClick={() => void c.fix(a, to?.id ?? "", reason.trim())}>{fix.label}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const words = (list: string[]): string => `${list.slice(0, 3).map((x) => `「${m.shown(x)}」`).join("")}${list.length > 3 ? `ほか ${list.length - 3} 行` : ""}`;

function Radios({ label, list, to, onPick }: { label: string; list: readonly Choice[]; to: Choice | null; onPick: (c: Choice) => void }) {
  return (
    <RadioGroup aria-label={label} value={to?.id ?? ""} onValueChange={(id) => { const x = list.find((o) => o.id === id); if (x) onPick(x); }} className="max-h-64 gap-0 overflow-y-auto rounded-md border">
      {list.map((o) => (
        <div key={o.id} className="flex items-center gap-2.5 border-b px-3 py-1.5 text-sm last:border-b-0">
          <RadioGroupItem id={`to-${o.id}`} value={o.id} />
          <label htmlFor={`to-${o.id}`} className="min-w-0 flex-1 cursor-pointer break-words">{m.shown(o.name)}{o.note ? <span className="ml-1.5 text-xs text-muted-foreground">{m.shown(o.note)}</span> : null}</label>
        </div>
      ))}
    </RadioGroup>
  );
}
function Search({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <>
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
        <Input type="text" role="searchbox" aria-label={label} placeholder={label} className="pl-8" value={value} onChange={(e) => onChange(e.target.value)} />
      </div>
      {children}
    </>
  );
}

/** 分類の木から（読んである「分類」の並び）。 */
function Classes({ to, onPick }: { to: Choice | null; onPick: (c: Choice) => void }) {
  const [q, setQ] = useState("");
  const all = new Set(st.tree.value.ids.keys());
  const list = m.linesOf(st.tree.value, all, q.trim()).filter((l) => !q.trim() || m.isHit(q, l));
  return (
    <Search label="分類の名前・別名で検索" value={q} onChange={setQ}>
      {list.length ? <Radios label="付け替える先の分類" list={list.slice(0, FIRST).map((l) => ({ id: l.n.id, name: l.n.key, note: l.alias ? `別名「${l.alias}」` : "" }))} to={to} onPick={onPick} /> : <Note>該当する分類なし</Note>}
      {list.length > FIRST ? <Note>ほか {m.count(list.length - FIRST)} 件。名前で検索</Note> : null}
    </Search>
  );
}

/** 登録の検索（MIKAGE に聞く）。 */
function Items({ item, to, onPick }: { item: string; to: Choice | null; onPick: (c: Choice) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ total: number; choices: Choice[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => api.choices(item, q.trim()).then((v) => { if (live) { setFound(v); setError(""); } }, (e: unknown) => { if (live) setError(st.said(e)); }), q ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [item, q]);
  return (
    <Search label="名前・ID で検索" value={q} onChange={setQ}>
      {error ? <Problem>候補の取得に失敗: {error}</Problem> : !found ? <Spinner /> : found.choices.length ? <Radios label="付け替える先" list={found.choices.map((x) => ({ ...x, note: [x.note, x.id === x.name ? "" : x.id].filter(Boolean).join("・") }))} to={to} onPick={onPick} /> : <Note>該当する登録なし</Note>}
      {found && found.total > found.choices.length ? <Note>ほか {m.count(found.total - found.choices.length)} 件。名前で検索</Note> : null}
    </Search>
  );
}
