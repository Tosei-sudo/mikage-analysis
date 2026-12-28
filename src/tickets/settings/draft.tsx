// 設定のタブの共通の枠: 直している途中の値、保存・取消の帯、保存していない変更があるときに離れる前の確かめ。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Note, Problem } from "@/components/app";
import { newId, type Project, type Setting } from "../api";
import { messageOf, oneSetting, say } from "../more/base";
import * as st from "../state";

/** 新しい設定の ID。窓を開いているあいだは同じ（答えが届かず押し直したときに、2 つにならないように）。 */
export const useSettingId = (): string => useState(() => newId("setting"))[0];

/** 設定を保存して、読み直す。set の一部だけでもよい。more.id: 新しい設定の ID（useSettingId）、more.revision: 直し始めた版。 */
export async function saveSetting(project: string, type: string, row: Setting | undefined, set: { name?: string; body?: object; active?: boolean; shared?: boolean; order?: number },
  more: { id?: string; revision?: number } = {}): Promise<Setting> {
  const which = row ? { id: row.id, revision: more.revision ?? row.revision } : { newId: more.id ?? newId("setting") };
  const v = await st.call<{ setting: Setting }>("setting_save", { ...which, project, type, set });
  await st.reloadHome();
  return v.setting;
}
export async function deleteSetting(row: Setting): Promise<void> {
  await st.call("setting_delete", { id: row.id });
  await st.reloadHome();
}

/** 保存していない変更があるうちは、画面・タブを移る前に確かめる（../state.ts の guard）。 */
export function useUnsaved(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const back = st.guard(() => st.sure("保存していない変更", "この設定に保存していない変更あり。破棄する", "破棄", true));
    const close = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", close);
    return () => {
      back();
      window.removeEventListener("beforeunload", close);
    };
  }, [dirty]);
}

export interface Draft<T> { value: T; set: (v: T) => void; dirty: boolean; busy: boolean; why: string; save: () => Promise<void>; reset: () => void }

/** 1 プロジェクトに 1 行の設定の、直している途中の値。ほかの人が先に変えたら、保存は MIKAGE が断る（直し始めた版を送る）。 */
export function useSetting<T extends object>(project: Project, type: string, read: (body: unknown) => T): Draft<T> {
  const row = oneSetting(project.id, type);
  const saved = useMemo(() => read(row?.active === false ? {} : row?.body), [row?.id, row?.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState<{ value: T; revision?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const value = draft?.value ?? saved;
  const dirty = draft !== null && JSON.stringify(draft.value) !== JSON.stringify(saved);
  useUnsaved(dirty);
  return {
    value, dirty, busy, why,
    set: (v) => { setDraft({ value: v, revision: draft ? draft.revision : row?.revision }); setWhy(""); },
    reset: () => { setDraft(null); setWhy(""); },
    save: async () => {
      if (!draft) return;
      setBusy(true);
      setWhy("");
      try {
        await saveSetting(project.id, type, row, { body: draft.value, active: true }, { revision: draft.revision });
        setDraft(null);
        say("設定を保存");
      } catch (e) {
        setWhy(messageOf(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

/** タブの中身と、下の「保存・取消」。変えられない人には、同じものを読むだけで。 */
export function SettingForm<T>({ project, draft, problem = "", about, children }: { project: Project; draft: Draft<T>; problem?: string; about?: ReactNode; children: ReactNode }) {
  const can = project.can.manage;
  return (
    <form className="flex max-w-5xl flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (can && draft.dirty && !problem && !draft.busy) void draft.save(); }}>
      {about ? <Note>{about}</Note> : null}
      <fieldset disabled={!can || draft.busy} className="contents">{children}</fieldset>
      {can ? (
        <div className="sticky -bottom-4 z-10 -mb-4 flex flex-wrap items-center gap-2 border-t bg-background py-3">
          <Button type="submit" disabled={!draft.dirty || Boolean(problem) || draft.busy}>{draft.busy ? <Spinner /> : null}保存</Button>
          <Button type="button" variant="outline" disabled={!draft.dirty || draft.busy} onClick={draft.reset}>取消</Button>
          {draft.why ? <Problem>{draft.why}</Problem> : problem && draft.dirty ? <Note className="text-destructive">{problem}</Note> : draft.dirty ? <Note>保存していない変更あり</Note> : null}
        </div>
      ) : null}
    </form>
  );
}

/** 設定の中のまとまり（見出しと、その下）。 */
export function Part({ title, about, children }: { title: string; about?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2"><h3 className="text-sm font-semibold">{title}</h3>{about ? <Note>{about}</Note> : null}</div>
      {children}
    </section>
  );
}
