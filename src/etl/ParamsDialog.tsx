// 実行時の値（Web ツールの入力）: 名前・種類・既定・表示名・英名（Web ツールの入力の名前）・選択肢と、試し実行で使う値。
import { useEffect, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { signal } from "@preact/signals-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Note } from "@/components/app";
import { PARAM_TYPES, paramKey, type Param, type ParamType } from "./model";
import * as st from "./state";

export const paramsOpen = signal(false);

const NAME = /^[^\s{}+\-]+$/;

export function ParamsDialog() {
  const open = paramsOpen.value;
  const p = st.pipeline.value;
  const [rows, setRows] = useState<Param[]>(p.params);
  const [values, setValues] = useState<Record<string, string>>(st.tryValues.value);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      setRows(st.pipeline.peek().params.map((x) => ({ ...x })));
      setValues({ ...st.tryValues.peek() });
      setError("");
    }
  }, [open]);
  if (!open) return null;
  const put = (i: number, change: Partial<Param>) => setRows(rows.map((x, k) => (k === i ? { ...x, ...change } : x)));
  const apply = () => {
    const names = new Set<string>();
    for (const r of rows) {
      if (!NAME.test(r.name)) return setError(`名前「${r.name}」には空白・{}・+・- を使用不可`);
      if (names.has(r.name)) return setError(`名前「${r.name}」が重複`);
      names.add(r.name);
      if (r.type === "choice" && !(r.choices ?? []).length) return setError(`「${r.name}」の選択肢を入力`);
    }
    const clean = rows.map((r) => Object.fromEntries(Object.entries({
      ...r,
      default: r.type === "number" && r.default !== "" && r.default !== undefined && Number.isFinite(Number(r.default)) ? Number(r.default) : r.default,
      choices: r.type === "choice" ? r.choices : undefined,
    }).filter(([, v]) => v !== undefined && v !== "")) as unknown as Param);
    st.set({ ...st.pipeline.peek(), params: clean });
    st.tryValues.value = Object.fromEntries(Object.entries(values).filter(([k, v]) => names.has(k) && v !== ""));
    paramsOpen.value = false;
  };
  const shown = { ...p, params: rows };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) paramsOpen.value = false; }}>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>実行時の値</DialogTitle>
          <DialogDescription>
            Web ツールの入力になる値。部品の設定に {"{名前}"} で挿入（日時は {"{基準日時-7d}"}・{"{基準日時-日数d}"} のように加算・減算が可能。{"{now}"} は実行した時刻）。
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto">
          <table className="w-full text-sm" aria-label="実行時の値">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="px-1 py-1 font-normal">名前</th><th className="px-1 font-normal">種類</th><th className="px-1 font-normal">既定</th>
                <th className="px-1 font-normal">表示名（任意）</th><th className="px-1 font-normal">英名（Web ツールの入力）</th>
                <th className="px-1 font-normal">試し実行の値</th><th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="align-top">
                  <td className="p-1"><Input aria-label={`値 ${i + 1} の名前`} className="h-8" value={r.name} onChange={(e) => put(i, { name: e.target.value.trim() })} /></td>
                  <td className="p-1">
                    <NativeSelect aria-label={`値 ${i + 1} の種類`} className="h-8" value={r.type} onChange={(e) => put(i, { type: e.target.value as ParamType })}>
                      {PARAM_TYPES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                    </NativeSelect>
                    {r.type === "choice" ? (
                      <Input aria-label={`値 ${i + 1} の選択肢`} className="mt-1 h-8" placeholder="選択肢（, 区切り）" value={(r.choices ?? []).join(", ")}
                        onChange={(e) => put(i, { choices: e.target.value.split(/[,、]/).map((x) => x.trim()).filter(Boolean) })} />
                    ) : null}
                  </td>
                  <td className="p-1">
                    <Input aria-label={`値 ${i + 1} の既定`} className="h-8" value={r.default === undefined ? "" : String(r.default)}
                      placeholder={r.type === "date" ? "空 = 実行した時刻" : ""} onChange={(e) => put(i, { default: e.target.value })} />
                  </td>
                  <td className="p-1"><Input aria-label={`値 ${i + 1} の表示名`} className="h-8" value={r.label ?? ""} onChange={(e) => put(i, { label: e.target.value || undefined })} /></td>
                  <td className="p-1">
                    <Input aria-label={`値 ${i + 1} の英名`} className="h-8 font-mono text-xs" value={r.key ?? ""} placeholder={paramKey(shown, i)}
                      onChange={(e) => put(i, { key: e.target.value.trim() || undefined })} />
                  </td>
                  <td className="p-1">
                    <Input aria-label={`値 ${i + 1} の試し実行の値`} className="h-8" value={values[r.name] ?? ""} placeholder="既定のまま"
                      onChange={(e) => setValues({ ...values, [r.name]: e.target.value })} />
                  </td>
                  <td className="p-1"><Button variant="ghost" size="icon-sm" aria-label={`値 ${i + 1} を削除`} title="削除" onClick={() => setRows(rows.filter((_, k) => k !== i))}><XIcon /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length ? <Note className="p-2">実行時の値なし。期間・距離などを追加すると、Web ツールの呼び出し時に変更可能。</Note> : null}
          <div className="mt-2 flex flex-wrap gap-1">
            <Button variant="outline" size="sm" onClick={() => setRows([...rows, { name: `値${rows.length + 1}`, type: "text" }])}><PlusIcon />値を追加</Button>
            <Button variant="ghost" size="sm" onClick={() => setRows([...rows, { name: "基準日時", type: "date", default: "", key: "base_time" }, { name: "日数", type: "number", default: 7, key: "days" }])}
              disabled={rows.some((r) => r.name === "基準日時" || r.name === "日数")}>例: 基準日時と日数を追加</Button>
          </div>
          <Note className="mt-2">英名は英数字と _（先頭は英字）。空の場合は、名前が英数字なら名前と同じ、それ以外は param1・param2…。日時は「2026-12-20 09:00」の形式で入力。</Note>
        </div>
        {error ? <div className="text-sm text-destructive" role="alert">{error}</div> : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => { paramsOpen.value = false; }}>取消</Button>
          <Button onClick={apply}>決定</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
