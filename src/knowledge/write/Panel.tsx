// 書く画面の右の欄: 種類・分類・見直しの時期・機密区分・変更のひとこと・近い記事。
import { type ReactNode, useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Picker } from "@/components/pick";
import { Note } from "@/components/app";
import { LevelPick } from "../../app/LevelPick";
import { dayText } from "../../core/zone";
import type { Article, Kind } from "../api";
import { ArticleDialog } from "../ArticleDialog";
import { TABLE, floorOf, leveled } from "../levels";
import * as m from "../model";
import { LinkChip } from "../parts";
import * as st from "../state";
import { targetsOf, valueOf } from "../targets";
import * as wr from "../writing";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return <section aria-label={title} className="flex flex-col gap-1.5"><h2 className="text-xs font-semibold text-muted-foreground">{title}</h2>{children}</section>;
}

export function Panel() {
  const f = wr.form.value;
  const home = st.home.value!;
  const before = wr.session.value?.before ?? null;
  const floor = floorOf(wr.shots.value.map((id) => wr.pics.value.get(id)?.figure?.level ?? ""));
  const months = [...new Set([...home.reviewMonths, f.reviewMonths])].sort((a, b) => a - b);
  return (
    <aside aria-label="記事の設定" className="flex w-[clamp(16rem,24vw,21rem)] shrink-0 flex-col gap-5 overflow-y-auto border-l bg-background px-4 py-4">
      <Part title="種類">
        <RadioGroup aria-label="種類" className="gap-1.5" value={f.kind} onValueChange={(v) => wr.set({ kind: v as Kind })}>
          {home.kinds.map((k) => (
            <label key={k.id} title={k.about} className="flex cursor-pointer items-center gap-2 text-sm">
              <RadioGroupItem value={k.id} />{k.name}<span className="text-xs text-muted-foreground">{m.needsApproval(home, before, k.id) ? "承認してから公開" : "すぐ公開"}</span>
            </label>
          ))}
        </RadioGroup>
      </Part>
      <Targets />
      <Part title="見直しの時期">
        <Picker label="見直しの時期" className="w-full" value={[String(f.reviewMonths)]} choices={months.map((n) => ({ value: String(n), label: n ? `${m.monthsWord(n)}（${dayText(m.reviewDay(Date.now(), n))}）` : "なし" }))} onChange={([v]) => wr.set({ reviewMonths: Number(v) })} />
      </Part>
      {leveled.value ? (
        <Part title="機密区分">
          <LevelPick table={TABLE} className="w-full" value={f.level} floor={floor} floorWord={floor ? "表と掲載した写真" : "表"} onChange={(level) => wr.set({ level })} />
        </Part>
      ) : null}
      <Part title="変更のひとこと">
        <Input aria-label="変更のひとこと" placeholder="例: コンテナ船の実例を追加" title="版の一覧に表示" maxLength={400} value={f.note} onChange={(e) => wr.set({ note: e.target.value })} />
      </Part>
      <Close />
    </aside>
  );
}

function Targets() {
  const links = wr.form.value.links;
  const tree = st.tree.value;
  const all = useMemo(() => targetsOf(tree), [tree]);
  const put = (values: string[]) => {
    // 消えた分類は、選ぶ一覧にないので、そのまま残す（× で外せる）
    const kept = links.filter((x) => values.includes(valueOf(x)) || !all.links.has(valueOf(x)));
    wr.set({ links: [...kept, ...values.filter((v) => !kept.some((x) => valueOf(x) === v)).flatMap((v) => all.links.get(v) ?? [])] });
  };
  return (
    <Part title="分類">
      <div className="flex flex-wrap items-center gap-1.5">
        {links.map((x) => <LinkChip key={valueOf(x)} link={x} short onRemove={() => wr.set({ links: links.filter((y) => y !== x) })} />)}
        <Picker label="分類・個体を追加" multi search choices={all.choices} value={links.map(valueOf)} onChange={put}>
          <button type="button" className="inline-flex items-center gap-1 rounded-full border border-dashed border-input px-2.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"><PlusIcon className="size-3" />分類・個体</button>
        </Picker>
      </div>
      {links.length ? null : <Note>設定した分類の記録フォームに、この記事を表示</Note>}
    </Part>
  );
}

/** 近い記事: 同じ分類（その上下も）の記事と、題名の似た記事。同じことを 2 つ書かないように。 */
function near(all: Article[], id: string, f: wr.Form): Article[] {
  const keys = m.keysOf(f);
  const words = m.foldText(f.title).split(/[^\p{L}\p{N}]+|と|の|を/u).filter((x) => x.length > 1);
  const score = (a: Article): number => {
    const own = m.keysOf(a);
    const close = Math.max(0, ...keys.flatMap((k) => own.map((o) => (o === k ? 3 : o.startsWith(`${k} > `) || k.startsWith(`${o} > `) ? 1 : 0))));
    const title = m.foldText(a.title);
    return close + words.filter((w) => title.includes(w)).length + (close && a.kind === f.kind ? 0.5 : 0);
  };
  return all.filter((a) => !a.archived && a.id !== id).map((a) => ({ a, n: score(a) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n || m.newest(x.a, y.a)).slice(0, 5).map((x) => x.a);
}
function Close() {
  const [read, setRead] = useState("");
  const list = near(st.shelf.value.articles, wr.session.value?.id ?? "", wr.form.value);
  if (!list.length) return null;
  return (
    <Part title="近い記事">
      <ul className="flex flex-col gap-1 rounded-md border bg-page px-3 py-2 text-sm">
        {list.map((a) => <li key={a.id}><button type="button" className="text-left text-primary hover:underline" title={a.summary} onClick={() => setRead(a.id)}>{a.title}</button></li>)}
      </ul>
      {read ? <ArticleDialog key={read} id={read} onClose={() => setRead("")} /> : null}
    </Part>
  );
}
