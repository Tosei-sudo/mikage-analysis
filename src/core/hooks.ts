/**
 * テストと調べもののための入口（window.__analysis）。main.ts が中身を入れ、あとから読む画面の部品は、読まれたときに自分の分を足す
 * （ここに足すために main.ts から読むと、使わない画面まで最初に読むことになる）。
 */
export const hooks: Record<string, unknown> = {};
