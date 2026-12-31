// 設定のうち、いくつでも作れるもの（自動化・テンプレート・繰り返し）の共通の一覧: 使う・使わない、直す、複製、削除。
import type { ReactNode } from "react";
import { CopyIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Project, Setting } from "../api";
import { fail, settingsOf } from "../more/base";
import { ActDialog } from "../more/parts";
import { saveSetting } from "./draft";

export type Asked = { kind: "new"; from?: Setting } | { kind: "edit" | "delete"; row: Setting };

export function ListTab({ project, type, about, add, empty, words, detail, ask, withSwitch = true }: {
  project: Project; type: string; about: ReactNode; add: string; empty: string; words: (s: Setting) => ReactNode; detail?: (s: Setting) => ReactNode; ask: (a: Asked) => void; withSwitch?: boolean;
}) {
  const list = settingsOf(project.id, type);
  const can = project.can.manage;
  const turn = (s: Setting, active: boolean) => void saveSetting(project.id, type, s, { active }).catch((e) => fail("変更", e));
  return (
    <div className="flex max-w-5xl flex-col gap-3">
      <Note>{about}</Note>
      <ul className="flex flex-col gap-2" aria-label={add}>
        {list.map((s) => (
          <li key={s.id} aria-label={s.name || "名前なし"} className="flex items-center gap-3 rounded-md border px-3 py-2.5">
            {withSwitch ? <Switch checked={s.active} disabled={!can} aria-label={`${s.name}を使用`} title={s.active ? "使用中" : "停止中"} onCheckedChange={(v) => turn(s, v)} /> : null}
            <div className={cn("flex min-w-0 flex-1 flex-col gap-0.5", withSwitch && !s.active && "opacity-60")}>
              <span className="text-sm font-semibold">{s.name || "名前なし"}</span>
              <span className="text-xs">{words(s)}</span>
              {detail ? <Note>{detail(s)}</Note> : null}
            </div>
            {can ? (
              <>
                <Button variant="outline" size="sm" onClick={() => ask({ kind: "edit", row: s })}>編集…</Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`${s.name}の操作`}><EllipsisIcon /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => ask({ kind: "new", from: s })}><CopyIcon />複製…</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: "delete", row: s })}>削除…</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null}
          </li>
        ))}
        {list.length ? null : <li><Note>{empty}</Note></li>}
      </ul>
      {can ? <Button className="self-start" size="sm" onClick={() => ask({ kind: "new" })}><PlusIcon />{add}</Button> : <Note>変更は管理者のみ</Note>}
    </div>
  );
}

export function DeleteDialog({ row, about, onClose, act }: { row: Setting; about: string; onClose: () => void; act: () => Promise<unknown> }) {
  return <ActDialog title={`「${row.name || "名前なし"}」を削除`} action="削除" danger about={about} onClose={onClose} act={act} />;
}
/** 複製の名前。 */
export const copyName = (name: string): string => (name ? `${name} のコピー` : "");
