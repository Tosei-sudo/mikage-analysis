// ログ分析「稼働状況」: 時間の言葉・帯・数・知らせ・「この時間のログ」の期間（src/logs/uptime.ts）。
import { describe, expect, it } from "vitest";
import { bandText, counts, firstBad, lasted, logPeriod, ongoingOf, parts, sinceWord, spanWord, ticketHash, toldLines, toldWord, when, type Board, type Incident, type Item } from "../../src/logs/uptime";

const HOUR = 3_600_000;
const MINUTE = 60_000;
/** 2026-12-30 10:25（日本時間）。 */
const NOW = Date.UTC(2026, 11, 30, 1, 25);
const item = (id: string, over: Partial<Item> = {}): Item => ({ id, group: "jobs", name: id, place: "", level: "ok", since: NOW - 30 * HOUR, value: "", waiting: "", title: "", why: "", affects: "", hints: "", log: "", band: [], ...over });
const incident = (over: Partial<Incident> = {}): Incident => ({ id: "INC-1", level: "stop", from: NOW - 90 * MINUTE, to: null, until: null, title: "定期照合が動いていない", why: "", affects: "", hints: "",
  targets: [{ id: "follow", name: "定期照合" }], mail: { stop: NOW - 90 * MINUTE, back: null }, ticket: "", quiet: false, gone: null, by: null, ...over });
const board = (items: Item[], incidents: Incident[] = [], over: Partial<Board> = {}): Board => ({ now: NOW, folder: "Z:/up", summaryAt: "08:00", at: NOW, pc: "PC1", minutes: 5, old: false, mail: true, mute: null,
  groups: [{ key: "jobs", label: "定期処理", items }], incidents, ...over });

describe("稼働状況", () => {
  it("続いた時間と、いつから", () => {
    expect([0, 29_000, 90 * MINUTE, 2 * HOUR, 50 * HOUR, 48 * HOUR].map(lasted)).toEqual(["0 分", "0 分", "1 時間 30 分", "2 時間", "2 日 2 時間", "2 日"]);
    expect([when(NOW - 90 * MINUTE, NOW), when(NOW - 13 * HOUR, NOW)]).toEqual(["08:55", "12-29 21:25"]);
    expect(sinceWord(NOW - 90 * MINUTE, null, NOW)).toBe("08:55 から 1 時間 30 分");
    expect(sinceWord(NOW - 90 * MINUTE, NOW - 60 * MINUTE, NOW)).toBe("08:55 〜 09:25（30 分）");
    expect(spanWord(incident(), NOW)).toBe("続いている（1 時間 30 分）");
    expect(spanWord(incident({ to: NOW - 75 * MINUTE }), NOW)).toBe("15 分で復旧");
    expect(spanWord(incident({ to: NOW - 75 * MINUTE, gone: true }), NOW)).toBe("15 分（確認の対象から外れた）");
    expect(spanWord(incident({ level: "work", until: NOW + HOUR }), NOW)).toBe("11:25 まで");
    expect(spanWord(incident({ level: "work", to: NOW, until: NOW }), NOW)).toBe("1 時間 30 分");
  });

  it("直前 24 時間の帯: 確かめていない時間は空き", () => {
    const x = item("a", { band: [[NOW - 24 * HOUR, NOW - 12 * HOUR, "ok"], [NOW - 12 * HOUR, NOW - 6 * HOUR, "stop"], [NOW - 3 * HOUR, NOW, "ok"]] });
    expect(parts(x, NOW).map((p) => [p.left, p.width, p.text])).toEqual([[0, 50, "12-29 10:25 〜 12-29 22:25 正常"], [50, 25, "12-29 22:25 〜 04:25 停止"], [87.5, 12.5, "07:25 〜 今 正常"]]);
    expect(bandText(x, NOW)).toBe("直前 24 時間: 12-29 22:25 〜 04:25 停止");
    expect(bandText(item("b"), NOW)).toBe("直前 24 時間に停止・注意なし");
  });

  it("数・はじめに選ぶもの・続いている出来事", () => {
    const b = board([item("a"), item("n", { level: "note" }), item("follow", { level: "stop" }), item("x", { level: "none" })], [incident({ id: "OLD", to: NOW - HOUR }), incident()]);
    expect(counts(b)).toEqual({ stop: 1, note: 1, ok: 1, none: 1 });
    expect(firstBad(b)?.id).toBe("follow");
    expect(firstBad(board([item("a"), item("n", { level: "note" })]))?.id).toBe("n");
    expect(firstBad(board([item("a")]))).toBeNull();
    expect(ongoingOf(b, b.groups[0].items[2])?.id).toBe("INC-1");
    expect(ongoingOf(b, b.groups[0].items[0])).toBeNull();
  });

  it("だれに、いつ知らせたか", () => {
    const b = board([]);
    const back = incident({ to: NOW - 60 * MINUTE, mail: { stop: NOW - 90 * MINUTE, back: NOW - 60 * MINUTE } });
    expect([toldLines(back, b), toldWord(back, b)]).toEqual([["08:55 停止をメール", "09:25 復旧をメール"], "08:55 メール"]);
    expect([toldLines({ ...back, ticket: "TKT-000128" }, b).at(-1), ticketHash("TKT-000128")]).toEqual(["チケット TKT-000128", "#tickets/TKT-000128"]);
    const note = incident({ level: "note", mail: { stop: null, back: null } });
    expect([toldLines(note, b), toldWord(note, b)]).toEqual([["平日 08:00 の朝のまとめに掲載"], "朝のまとめ"]);
    const none = incident({ mail: { stop: null, back: null } });
    expect(toldLines(none, b)).toEqual(["メールは未送信（次の確認で送信）"]);
    expect(toldLines({ ...none, quiet: true }, b)).toEqual(["知らせを止めていたため、メールなし"]);
    expect(toldLines(none, { ...b, mute: { id: "W", from: NOW, until: NOW + HOUR, by: "sato", title: "" } })).toEqual(["知らせを止めていたため、メールなし"]);
    expect([toldLines(none, { ...b, mail: false }), toldWord(none, b), toldWord(note, { ...b, mail: false })]).toEqual([["メールの設定（notices.mail）がないため、記録だけ"], "なし", "なし"]);
    expect(toldWord(incident({ level: "work" }), b)).toBe("なし");
  });

  it("この時間のログ: 前後 10 分、長いものは始まりから 1 日", () => {
    expect(logPeriod(NOW - 90 * MINUTE, null, NOW)).toEqual({ from: NOW - 100 * MINUTE, to: NOW });
    expect(logPeriod(NOW - 90 * MINUTE, NOW - 60 * MINUTE, NOW)).toEqual({ from: NOW - 100 * MINUTE, to: NOW - 50 * MINUTE });
    expect(logPeriod(NOW - 72 * HOUR, null, NOW)).toEqual({ from: NOW - 72 * HOUR - 10 * MINUTE, to: NOW - 48 * HOUR + 10 * MINUTE });
  });
});
