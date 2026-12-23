// ダッシュボードの「共有…」の窓（チームか人を「編集できる」「見るだけ」で足す・全員の一覧に出すか・作成者を変える・リンク）と、
// 上の欄のボタン・一覧の札・設定の窓の「見せる相手」。決まりは sharing.ts、書くのは MIKAGE。
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { LinkIcon, UsersIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../core/esri.js";
import { initialOf } from "./comments";
import * as masters from "./masters";
import type { DashItem } from "./model";
import { PUBLISH_MODES, type Publishing, homeId } from "./review";
import { type Member, type MemberRole, type Offer, MEMBER_ROLES, memberNote, offersOf, sameMember, sharedWords, withMember } from "./sharing";
import * as st from "./state";

/** 狭い画面では絵だけにして、ダッシュボードの題の幅を残す（TalkPane と同じ幅）。 */
const LABEL = "max-[1359px]:hidden";

// ---- 上の欄・一覧・設定の窓 ------------------------------------------------------------------------------

/** 「共有…」と「リンクをコピー」（MIKAGE なしでは、リンクだけ）。 */
export function ShareButtons() {
  const ro = st.readOnly.value;
  return (
    <>
      {ro ? null : <Button id="dashPeople" variant="outline" size="sm" aria-label="共有…" title="見せる相手と、編集できるチーム・人" onClick={() => { st.shareOpen.value = true; }}><UsersIcon /><span className={LABEL}>共有…</span></Button>}
      <LinkButton id="dashShare" compact={!ro} />
    </>
  );
}

function LinkButton({ id, compact = false, published = false }: { id: string; compact?: boolean; published?: boolean }) {
  const [open, setOpen] = useState(false);
  const url = st.shareLink(true, published);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      status("共有のリンクをコピー（MIKAGE が動いている PC で開く）");
    } catch {
      setOpen(true);
    }
  };
  if (!url) return null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Button id={id} variant="outline" size={compact ? "icon-sm" : "sm"} aria-label="リンクをコピー" onClick={() => void copy()} title={`リンクをコピー: ${url}`}><LinkIcon />{compact ? null : "リンクをコピー"}</Button>
      <DropdownMenuTrigger asChild><span /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[28rem] p-2">
        <Note className="pb-1">このアドレスをコピー（MIKAGE が動いている PC で開く）</Note>
        <Input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="共有のリンク" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 一覧の札: 自分のものは見せている相手、共有されたものはできること。 */
export function PeopleBadge({ it }: { it: DashItem }) {
  if (it.role === "edit") return <Badge variant="outline" className="border-primary/40 bg-primary/10 text-primary">編集できる</Badge>;
  if (it.role === "view") return <Badge variant="outline">見るだけ</Badge>;
  if (!it.mine) return null;
  if (it.members.length) return <Badge variant="outline" title={it.members.map((m) => m.name).join("・")}>{sharedWords(it.members)}</Badge>;
  return it.shared ? null : <Badge variant="outline">自分のみ</Badge>;
}

/** 設定の窓の「見せる相手」（保存してあるもの。変えるのは「共有…」で）。 */
export function SharedNow() {
  const it = st.item.value;
  if (!it) return null;
  return (
    <>
      <span className="text-sm">{[it.shared ? "全員の一覧に表示" : "", sharedWords(it.members)].filter(Boolean).join("・") || "自分のみ"}{it.publishing === "review" ? "（承認してから公開）" : ""}</span>
      {it.mine ? <Button variant="outline" size="xs" onClick={() => { st.shareOpen.value = true; }}>共有…</Button> : null}
    </>
  );
}

// ---- 相手を選ぶ欄 --------------------------------------------------------------------------------------

/** 打つと下に候補が出る欄（↑↓ と Enter、またはマウスで選ぶ）。選んだら value に入り、文字を変えると外れる。loading の間は候補の代わりに「読み込み中」。 */
function Picker({ label, placeholder, offers, query, value, onQuery, onPick, disabled, loading = false }: {
  label: string; placeholder: string; offers: Offer[]; query: string; value: Offer | null; onQuery: (q: string) => void; onPick: (o: Offer) => void; disabled?: boolean; loading?: boolean;
}) {
  const id = useId();
  /* 窓を開くとこの欄に移るので、移っただけでは候補を出さない（下の相手の行が隠れる）。押すか打つと出る */
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const list = open && !value ? offers.slice(0, 50) : [];
  const now = Math.min(at, list.length - 1);
  const pick = (o: Offer) => { onPick(o); setOpen(false); };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else setAt((now + (e.key === "ArrowDown" ? 1 : list.length - 1)) % Math.max(1, list.length));
    } else if (e.key === "Enter" && list[now] && query.trim()) {
      e.preventDefault();
      pick(list[now]);
    } else if (e.key === "Escape" && list.length) {
      // 窓は閉じず、候補だけ閉じる
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <div className="relative min-w-0 flex-1">
      <Input className="h-9" value={query} aria-label={label} placeholder={placeholder} disabled={disabled} autoComplete="off" role="combobox" aria-expanded={list.length > 0} aria-controls={id}
        aria-activedescendant={list.length ? `${id}-${now}` : undefined} onChange={(e) => { onQuery(e.target.value); setOpen(true); setAt(0); }} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={key} />
      {list.length ? (
        <ul id={id} role="listbox" aria-label={`${label}の候補`} className="absolute top-full right-0 left-0 z-10 mt-1 max-h-60 overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          {list.map((o, i) => (
            <li key={`${o.kind}:${o.name}`} id={`${id}-${i}`} role="option" aria-selected={i === now} className={cn("flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm", i === now && "bg-accent")}
              onPointerMove={() => setAt(i)} onPointerDown={(e) => { e.preventDefault(); pick(o); }}>
              <Mark kind={o.kind} name={o.name} small />
              <span className="font-medium">{o.name}</span>
              <span className="min-w-0 flex-1 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{o.note}</span>
            </li>
          ))}
        </ul>
      ) : open && loading ? (
        <p role="status" className="absolute top-full right-0 left-0 z-10 mt-1 flex items-center gap-2 rounded-md border bg-popover px-3 py-2 text-sm text-muted-foreground shadow-md"><Spinner />チームと人を読み込み中…</p>
      ) : null}
    </div>
  );
}

/** 相手の頭文字の印（人は丸、チームは四角）。 */
function Mark({ kind, name, small = false }: { kind: Member["kind"]; name: string; small?: boolean }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center text-xs font-semibold", small ? "size-6" : "size-8", kind === "user" ? "rounded-full bg-primary/10 text-primary" : "rounded-md bg-success/10 text-success")}>
      {initialOf(name)}
    </span>
  );
}

function Row({ kind, name, note, children }: { kind: Member["kind"]; name: string; note: string; children?: ReactNode }) {
  return (
    <li className="memberRow flex items-center gap-2.5 border-t py-2" data-member={name}>
      <Mark kind={kind} name={name} />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="text-sm font-semibold break-all">{name}</span>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </span>
      {children}
    </li>
  );
}

const RoleSelect = ({ value, onChange, label }: { value: MemberRole; onChange: (v: MemberRole) => void; label: string }) => (
  <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value as MemberRole)}>
    {MEMBER_ROLES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
  </NativeSelect>
);

// ---- 窓 --------------------------------------------------------------------------------------------

export function ShareDialog() {
  const it = st.item.value;
  // 開くたびに、書きかけなしで始める
  return st.shareOpen.value && it?.id ? <ShareWindow key={homeId(it)} it={it} /> : null;
}

function ShareWindow({ it }: { it: DashItem }) {
  const sharing = st.listing.value?.sharing === true;
  const book = masters.teams.value;
  const reading = masters.info.value.team;
  const failed = reading.state === "error" ? reading.error : "";
  /* 読み終えるまでは足せない（チームの名前を打っても、チームか人か分からず「このユーザー名の人」になってしまう） */
  const loading = !book && (reading.state === "idle" || reading.state === "running");
  const [members, setMembers] = useState<Member[]>(it.members);
  const [shared, setShared] = useState(it.shared);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Offer | null>(null);
  const [role, setRole] = useState<MemberRole>("edit");
  /** 「作成者を変更…」を開いている。 */
  const [handing, setHanding] = useState(false);
  const [next, setNext] = useState("");
  const [heir, setHeir] = useState<Offer | null>(null);
  const [publishing, setPublishing] = useState<Publishing>(it.publishing ?? "");
  useEffect(() => { void masters.load(["team"]); }, []);
  const owner = { kind: "user" as const, name: it.owner };
  const offers = useMemo(() => (loading ? [] : offersOf(query, book, [...members, { kind: "user", name: it.owner }])), [loading, query, book, members, it.owner]);
  const heirs = useMemo(() => offersOf(next, book, [{ kind: "user", name: it.owner }], ["user"]), [next, book, it.owner]);
  const busy = Boolean(st.writing.value);
  const mayHand = it.mine || st.listing.value?.administers === true;
  const close = () => { st.shareOpen.value = false; };
  const add = (o: Offer | null) => {
    if (!o) return;
    setMembers(withMember(members, { kind: o.kind, name: o.name, role }));
    setQuery("");
    setPicked(null);
  };
  const draft = { shared, ...(sharing ? { members } : {}) };
  const mode = publishing !== (it.publishing ?? "");
  const people = shared !== it.shared || JSON.stringify(members) !== JSON.stringify(it.members);
  const changed = people || mode;
  // 承認できる人（作成者のほかに「編集できる」相手）がいるか・確認用がある間は変えられない
  const lone = publishing === "review" && !members.some((m) => m.role === "edit");
  const held = it.publishing === "review" && (it.draftOf ? it.revision > 0 : Boolean(it.draft));
  const save = async (to: string) => { if (await st.shareNow(homeId(it), it.mine && (people || (!to && !mode)) ? draft : null, it.mine && mode ? publishing : null, to)) close(); };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent id="shareDialog" className="gap-3 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="pr-6">「{it.title}」の共有</DialogTitle>
          <DialogDescription>
            {!it.mine ? `共有の相手を変えられるのは作成者（${it.owner}）だけ` : sharing ? "共有した相手の「共有された」の一覧に表示。「編集できる」相手は、編集して保存・前の版に戻すことも可能" : "見せる相手（チーム・人を選ぶには、管理者が表に列を追加: SHARED_WITH）"}
          </DialogDescription>
        </DialogHeader>
        {it.mine && sharing ? (
          <div className="flex items-center gap-2">
            <Picker label="チームか人を追加" placeholder="チームか人を追加" offers={offers} loading={loading} query={query} value={picked} onQuery={(q) => { setQuery(q); setPicked(null); }} onPick={(o) => { setPicked(o); setQuery(o.name); }} />
            <RoleSelect value={role} onChange={setRole} label="追加する相手ができること" />
            <Button id="shareAdd" variant="outline" size="sm" disabled={!picked && (loading || !query.trim())} onClick={() => add(picked ?? offers[0] ?? null)}>追加</Button>
          </div>
        ) : null}
        {failed ? <Notice tone="warn">チームの表を読めない（ユーザー名を打てば追加は可能）: {failed}</Notice> : null}
        <ul className="-my-1 max-h-[45vh] overflow-auto border-b">
          <Row kind="user" name={it.owner} note={it.mine ? "自分" : memberNote(owner, book)}>
            <span className="shrink-0 text-xs text-muted-foreground">作成者</span>
            {mayHand && !handing ? <Button id="shareOwner" variant="outline" size="sm" disabled={busy} onClick={() => setHanding(true)}>作成者を変更…</Button> : null}
          </Row>
          {members.map((m) => (
            <Row key={`${m.kind}:${m.name}`} kind={m.kind} name={m.name} note={memberNote(m, book)}>
              {it.mine ? (
                <>
                  <RoleSelect value={m.role} label={`${m.name} ができること`} onChange={(v) => setMembers(withMember(members, { ...m, role: v }))} />
                  <Button variant="ghost" size="icon-xs" aria-label={`${m.name} を外す`} title="共有をやめる" onClick={() => setMembers(members.filter((x) => !sameMember(x, m)))}><XIcon /></Button>
                </>
              ) : <span className="shrink-0 text-xs text-muted-foreground">{MEMBER_ROLES.find(([k]) => k === m.role)?.[1]}</span>}
            </Row>
          ))}
        </ul>
        {handing ? (
          <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3">
            <div className="flex items-center gap-2">
              <Picker label="新しい作成者" placeholder="新しい作成者のユーザー名" offers={heirs} query={next} value={heir} onQuery={(q) => { setNext(q); setHeir(null); }} onPick={(o) => { setHeir(o); setNext(o.name); }} />
              <Button variant="outline" size="sm" onClick={() => { setHanding(false); setNext(""); setHeir(null); }}>取消</Button>
              <Button id="shareOwnerOk" size="sm" disabled={busy || !heir} onClick={() => void save(heir!.name)}>{busy ? <Spinner /> : null}変更</Button>
            </div>
            <Note>共有の相手を変える・削除するのは、新しい作成者だけに。{it.mine ? "自分" : `今の作成者（${it.owner}）`}は「編集できる」相手として残る</Note>
          </div>
        ) : null}
        {it.mine
          ? <Check checked={shared} onChange={setShared} title="外しても、リンクを知っている人は開ける">全員の一覧に表示</Check>
          : <Note>{it.shared ? "全員の一覧に表示中" : "全員の一覧には出していない"}{it.publishing === "review" ? "・承認してから公開" : ""}</Note>}
        {it.mine && st.listing.value?.reviews ? (
          <FieldRow label="公開の仕方" note={publishing === "review" ? "保存は確認用に入り、申請した人以外の「編集できる」人が承認すると全員に反映" : "保存すると、すぐ全員に反映"}>
            <NativeSelect id="sharePublishing" size="sm" value={publishing} aria-label="公開の仕方" disabled={held} onChange={(e) => setPublishing(e.target.value as Publishing)}>
              {PUBLISH_MODES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            {held ? <Note>確認用があるため変更不可（公開するか、確認用を削除してから）</Note> : null}
          </FieldRow>
        ) : null}
        {lone ? <Notice tone="warn">承認できる人なし。「編集できる」相手を追加</Notice> : null}
        <div className="flex items-center gap-2">
          <LinkButton id="shareLink" published />
          <span className="flex-1" />
          <Button variant="outline" size="sm" onClick={close}>{it.mine ? "やめる" : "閉じる"}</Button>
          {it.mine ? <Button id="shareSave" size="sm" disabled={busy || !changed || (mode && lone)} onClick={() => void save("")}>{busy ? <><Spinner />保存中…</> : "保存"}</Button> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
