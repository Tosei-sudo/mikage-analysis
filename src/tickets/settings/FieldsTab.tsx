// 設定「項目」（FIELD）: プロジェクトの独自の項目と、状態ごとの必須・使わない項目の非表示。入力するのは ../fields/CustomFields.tsx。
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { InlineField, Note } from "@/components/app";
import type { Project } from "../api";
import { optionsOf } from "../more/base";
import { ChipList } from "../more/parts";
import { StateBadge, optionChoice } from "../parts";
import * as st from "../state";
import { Part, SettingForm, useSetting } from "./draft";
import { BUILT_IN, FIELD_TYPES, type Field, type FieldType, HIDEABLE, customKey, fieldsProblem, nextFieldId, readFields } from "./model";

export function FieldsTab({ project }: { project: Project }) {
  const draft = useSetting(project, "FIELD", readFields);
  const v = draft.value;
  const kinds = optionsOf(project.id, "KIND").map(optionChoice);
  const states = optionsOf(project.id, "STATE");
  const put = (i: number, part: Partial<Field>) => draft.set({ ...v, fields: v.fields.map((f, j) => (j === i ? { ...f, ...part } : f)) });
  const move = (i: number, by: number) => {
    const fields = [...v.fields];
    [fields[i], fields[i + by]] = [fields[i + by], fields[i]];
    draft.set({ ...v, fields });
  };
  // 消した項目の番号は使い回さない: チケットに残っている値の番号も見る
  const add = () => {
    const used = [...v.fields.map((f) => f.id), ...st.rows.peek().filter((r) => r.project === project.id).flatMap((r) => Object.keys(r.custom))];
    draft.set({ ...v, fields: [...v.fields, { id: nextFieldId(used), name: "", type: "text" }] });
  };
  const remove = (i: number) => {
    const key = customKey(v.fields[i].id);
    draft.set({ ...v, fields: v.fields.filter((_, j) => j !== i), required: Object.fromEntries(Object.entries(v.required).map(([k, l]) => [k, l.filter((x) => x !== key)]).filter(([, l]) => l.length)) });
  };
  const need = (at: string, key: string, on: boolean) => {
    const now = v.required[at] ?? [];
    const required = { ...v.required, [at]: on ? [...now, key] : now.filter((x) => x !== key) };
    if (!required[at].length) delete required[at];
    draft.set({ ...v, required });
  };
  const rows: [string, string][] = [...BUILT_IN, ...v.fields.map((f): [string, string] => [customKey(f.id), f.name || "（名前なし）"])];
  const can = project.can.manage;
  return (
    <SettingForm project={project} draft={draft} problem={fieldsProblem(v)}>
      <Part title="独自の項目" about="チケットの詳細と登録画面に表示">
        <div className="flex flex-col gap-2">
          {v.fields.map((f, i) => (
            <div key={f.id} role="group" aria-label={f.name || "新しい項目"} className="flex flex-col gap-2 rounded-md border px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Input autoFocus={!f.name && draft.dirty} className="h-8 w-56" maxLength={40} placeholder="項目の名前" aria-label="項目の名前" value={f.name} onChange={(e) => put(i, { name: e.target.value })} />
                <NativeSelect size="sm" aria-label="入力の形式" value={f.type} onChange={(e) => put(i, { type: e.target.value as FieldType })}>
                  {FIELD_TYPES.map(([t, w]) => <NativeSelectOption key={t} value={t}>{w}</NativeSelectOption>)}
                </NativeSelect>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">表示する種類<ChipList label="種類" none="すべて" disabled={!can} values={f.kinds ?? []} choices={kinds} onChange={(k) => put(i, { kinds: k.length ? k : undefined })} /></span>
                <span className="flex-1" />
                {can ? <span className="flex">
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`${f.name}を上へ`} title="上へ" disabled={!i} onClick={() => move(i, -1)}><ArrowUpIcon /></Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`${f.name}を下へ`} title="下へ" disabled={i === v.fields.length - 1} onClick={() => move(i, 1)}><ArrowDownIcon /></Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`${f.name}を削除`} title="削除（入力済みの値は残るが、画面では非表示）" onClick={() => remove(i)}><Trash2Icon /></Button>
                </span> : null}
              </div>
              <div className="flex flex-wrap items-start gap-3">
                {f.type === "choice" || f.type === "multi" ? <Choices value={f.choices ?? []} onChange={(choices) => put(i, { choices })} /> : null}
                <InlineField label="入力の説明" className="min-w-64 flex-1"><Input className="h-7 text-xs" maxLength={200} value={f.help ?? ""} placeholder="欄にマウスポインタを合わせると表示する短い説明（任意）" onChange={(e) => put(i, { help: e.target.value || undefined })} /></InlineField>
              </div>
            </div>
          ))}
          {v.fields.length ? null : <Note>独自の項目なし</Note>}
          {can ? <Button type="button" variant="outline" size="sm" className="self-start" onClick={add}><PlusIcon />項目</Button> : null}
        </div>
      </Part>
      <Part title="必須と非表示" about="必須: その状態に進めるときに入力が必要。「作成」は登録時">
        <div className="overflow-x-auto">
          <table className="border-collapse text-sm">
            <thead>
              <tr className="bg-muted text-xs text-muted-foreground">
                <th className="border px-3 py-2 text-left font-semibold">項目</th><th className="border px-3 py-2 font-semibold">作成</th>
                {states.map((s) => <th key={s.id} className="border px-2 py-2"><StateBadge id={s.id} /></th>)}
                <th className="border px-3 py-2 font-semibold">非表示</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([key, name]) => {
                const off = v.hidden.includes(key);
                return (
                  <tr key={key}>
                    <th className="border px-3 py-1 text-left font-normal whitespace-nowrap">{name}</th>
                    {["*", ...states.map((s) => s.id)].map((at) => (
                      <td key={at} className="border px-2 py-1 text-center">
                        <Checkbox disabled={off || !can} aria-label={`${name}を${at === "*" ? "作成" : st.optionOf(at)?.name}で必須に`} checked={!off && (v.required[at] ?? []).includes(key)} onCheckedChange={(on) => need(at, key, on === true)} />
                      </td>
                    ))}
                    <td className="border px-2 py-1 text-center">
                      {HIDEABLE.some(([k]) => k === key) ? (
                        <Checkbox aria-label={`${name}を非表示に`} checked={off} onCheckedChange={(on) => draft.set({ ...v, hidden: on === true ? [...v.hidden, key] : v.hidden.filter((x) => x !== key),
                          required: on === true ? Object.fromEntries(Object.entries(v.required).map(([k, l]) => [k, l.filter((x) => x !== key)]).filter(([, l]) => l.length)) : v.required })} />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Part>
    </SettingForm>
  );
}

/** 選択肢（1 行に 1 つ）。打っている間の空の行は、ほかへ移るまで残す。 */
function Choices({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(value.join("\n"));
  const listOf = (t: string) => [...new Set(t.split("\n").map((x) => x.trim()).filter(Boolean))];
  return (
    <InlineField label="選択肢" className="items-start">
      <Textarea className="min-h-20 w-56 text-xs" aria-label="選択肢（1 行に 1 つ）" placeholder="1 行に 1 つ" value={text} onChange={(e) => { setText(e.target.value); onChange(listOf(e.target.value)); }} onBlur={() => setText(listOf(text).join("\n"))} />
    </InlineField>
  );
}
