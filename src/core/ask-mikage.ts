// MIKAGE の生成 AI への頼み（「どう見せたい？」の mikage/propose、新規チケットの「文章から仮入力」の mikage/ticket-draft）。
import { MIKAGE_GONE } from "./mikage";

/** 答えがもらえなかったとき（MIKAGE の理由をそのまま）。 */
export class AskError extends Error {}

export async function askMikage(path: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store", signal });
  } catch (e) {
    throw new AskError((e as Error).name === "AbortError" ? "取消" : MIKAGE_GONE);
  }
  let value: Record<string, unknown> | null = null;
  try {
    value = JSON.parse(await res.text()) as Record<string, unknown> | null;
  } catch { /* JSON 以外の答え */ }
  const message = (value as { error?: { message?: string } } | null)?.error?.message;
  if (res.status === 404) throw new AskError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (message) throw new AskError(message);
  if (!res.ok || !value || typeof value !== "object") throw new AskError(`MIKAGE から応答なし（${res.status}）`);
  return value;
}
