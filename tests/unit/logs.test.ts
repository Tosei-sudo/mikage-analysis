// ログ分析: ログの読み取り・原因の推定・時計の差を直した突き合わせ・まとめ（src/logs）。
import { describe, expect, it } from "vitest";
import { RULES, candidates, causeOf, columnIn, oraIn, wholeDigits, type CodeText } from "../../src/logs/causes";
import { build, type Inputs } from "../../src/logs/match";
import { auditLine, mask, readLogFile, sameUser, serverLine, serverRowsOf, serverTime, serviceIn, serviceOfSource, type AuditRow, type ServerRow } from "../../src/logs/model";
import { pieces } from "../../src/logs/api";
import { LOG_COLUMNS, logRow } from "../../src/logs/rows";
import { badgeOf, detailText, sideWord, spanText, whatOf } from "../../src/logs/words";

const T = Date.UTC(2026, 11, 24, 2, 41, 7, 900);
const URL_OBS = "https://gis.example/arcgis/rest/services/Mikage/Observations/FeatureServer/0";
const ORA = "Underlying DBMS error [ORA-01438: value larger than specified precision allowed for this column] [MIKAGE.TBL_OBSERVATION]";

const edit = (over: Partial<AuditRow> = {}): AuditRow => ({
  ms: T, user: "tsudo", computer: "PC01", session: "a", seq: 5, kind: "edit", action: "add", target: URL_OBS, result: "failed", count: 1, error: "観測記録の保存に失敗［E305］",
  detail: { layer: "観測記録", failed: 1, ms: 400, refused: [{ id: null, columns: { PIXEL_X: 157587.99, PIXEL_Y: 4123.5, LON: 139.7, SHOT_AT: 1766540000000, COUNT: 1 }, chars: { NOTE: 12 }, why: "" }] }, ...over,
});
const said = (over: Partial<ServerRow> = {}): ServerRow => ({ ms: T - 200, level: "SEVERE", message: ORA, source: "Mikage/Observations.MapServer", machine: "GIS01", user: "tsudo", code: "10837", request: "r1", ...over });
const inputs = (over: Partial<Inputs> = {}): Inputs => ({
  audits: [{ rows: [edit()], clocks: [] }], servers: [{ rows: [said()], host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }],
  computer: "PC01", ahead: { "gis.example": 0 }, codes: new Map(), tableOf: (u) => (u === URL_OBS ? "TBL_OBSERVATION" : ""), ...over,
});

describe("ログの読み取り", () => {
  it("ArcGIS Server のログのファイル（<Msg>。書きかけの行は飛ばす）", () => {
    const rows = serverRowsOf(`<Msg time="2026-12-24T11:41:49,650" type="SEVERE" code="10837" source="Mikage/Observations.MapServer" process="1" thread="2" methodName="Edit" machine="GIS01.EXAMPLE" user="tsudo" elapsed="0.25" requestID="r1">a &lt;b&gt; &amp; &#12354;</Msg>
<Msg time='2026-12-24T11:41:50' type='WARNING' code='1' source='Server' machine='GIS01' user='' elapsed='' requestID=''><![CDATA[x token=abc123 y]]></Msg>
<Msg time="2026-12-24T11:42:00,000" type="SEVERE" code="2" sou`, true);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ ms: Date.UTC(2026, 11, 24, 11, 41, 49, 650), level: "SEVERE", message: "a <b> & あ", source: "Mikage/Observations.MapServer", machine: "GIS01.EXAMPLE", user: "tsudo", code: "10837", request: "r1", method: "Edit", elapsed: 250 });
    expect(rows[1].message).toBe("x token=… y");
    expect(rows[1].elapsed).toBeUndefined();
  });
  it("時刻は、この PC の時間帯か UTC か、印のとおり", () => {
    expect(serverTime("2026-12-24T11:41:49,650", false)).toBe(new Date(2026, 11, 24, 11, 41, 49, 650).getTime());
    expect(serverTime("2026-12-24T11:41:49,650+09:00", true)).toBe(Date.UTC(2026, 11, 24, 2, 41, 49, 650));
    expect(serverTime("きのう", false)).toBeNull();
  });
  it("管理 API の答えを保存した JSON", () => {
    const got = readLogFile(JSON.stringify({ hasMore: false, logMessages: [{ type: "SEVERE", message: "m", time: T, source: "Server", elapsed: "1.5", code: 9 }] }));
    expect(got).toEqual({ kind: "server", rows: [{ ms: T, level: "SEVERE", message: "m", source: "Server", machine: "", user: "", code: "9", request: "", method: "", elapsed: 1500 }] });
  });
  it("監査ログの JSON Lines と CSV（引用符・BOM）", () => {
    const line = JSON.stringify({ time: "2026-12-24T11:41:07.900+09:00", user: "u", computer: "PC", session: "s", seq: 1, kind: "error", action: "log", target: "", result: "error", detail: {}, error: "だめ" });
    const a = readLogFile(`${line}\n{書きかけ`);
    expect(a.kind === "audit" && a.rows.map((r) => [r.ms, r.error])).toEqual([[T, "だめ"]]);
    const b = readLogFile("\uFEFFtime,user,computer,session,seq,kind,action,target,result,count,ids,detail,error,prev\n"
      + '2026-12-24T11:41:07.900+09:00,u,PC,s,1,edit,add,https://x/,failed,2,"[]","{""ms"": 12}","a ""b"", c",0\r\n');
    expect(b.kind === "audit" && b.rows).toMatchObject([{ ms: T, kind: "edit", count: "2", detail: { ms: 12 }, error: 'a "b", c' }]);
    expect(readLogFile("ただの文").kind).toBe("unknown");
  });
  it("サービスと人の名前", () => {
    expect(serviceIn(`（${URL_OBS}）`)).toEqual({ service: "mikage/observations", layer: "0" });
    expect(serviceIn("場所: https://h/arcgis/rest/services/A%20B/FeatureServer")).toEqual({ service: "a b", layer: "" });
    expect(serviceOfSource("Mikage/Observations.MapServer")).toBe("mikage/observations");
    expect(serviceOfSource("Rest")).toBe("");
    expect(sameUser("CORP\\Tsudo", "tsudo@CORP")).toBe(true);
    expect(sameUser("a", "b")).toBe(false);
    expect(sameUser("", "b")).toBeNull();
    expect(mask("https://u:p@h/x?token=zz&f=json Bearer abcdefghij")).toBe("https://h/x?token=…&f=json Bearer …");
  });
});

describe("原因の推定", () => {
  const line = (text: string) => auditLine(edit({ error: text }), "k");
  it("データベースの番号は、日本語の文でも番号で", () => {
    expect(causeOf(line("ORA-01438: この列に許容される指定精度より大きな値です"), [], new Map())).toMatchObject({ id: "ORA-01438", look: "numbers" });
    expect(causeOf(line("保存できない"), [ORA], new Map()).id).toBe("ORA-01438");
    expect(causeOf(line("ORA-1438"), [], new Map()).id).toBe("ORA-01438");
    expect(causeOf(line("ORA-014380"), [], new Map()).id).not.toBe("ORA-01438");
    expect(causeOf(line("ORA-20123: 締め切り後"), [], new Map())).toMatchObject({ id: "ORA-20123", title: "データベースのトリガーが拒否" });
    expect(causeOf(line("ORA-07445"), [], new Map())).toMatchObject({ id: "ORA-07445" });
    expect(oraIn("x ORA-1 y")).toBe("ORA-00001");
  });
  it("サーバーが名指しした列（ORA-12899・ORA-01400）", () => {
    expect(columnIn('ORA-12899: value too large for column "MIKAGE"."TBL_OBSERVATION"."NOTE" (actual: 1300, maximum: 1000)')).toEqual({ column: "NOTE", actual: 1300, most: 1000 });
    expect(columnIn('ORA-12899: 列"MIKAGE"."TBL_OBSERVATION"."NOTE"の値が大きすぎます(実際: 1300、最大: 1000)')).toEqual({ column: "NOTE", actual: 1300, most: 1000 });
    expect(causeOf(line('ORA-01400: cannot insert NULL into ("MIKAGE"."TBL_OBSERVATION"."KIND")'), [], new Map())).toMatchObject({ id: "ORA-01400", column: "KIND" });
  });
  it("データベースの番号がなければ、MIKAGE のエラーコード、それもなければ文（番号の違いは同じもの）", () => {
    const codes = new Map<string, CodeText>([["E102", { code: "E102", text: "応答なし", cause: "混雑", remedy: "待つ", admin: "" }]]);
    expect(causeOf(line("応答なし［E102］"), [], codes)).toEqual({ id: "E102", title: "応答なし", why: "混雑", remedy: "待つ" });
    expect(causeOf(line("行 12 が不正"), [], codes).id).toBe(causeOf(line("行 345 が不正"), [], codes).id);
  });
  it("規則の番号は 1 つの規則にだけ", () => {
    for (const n of ["01438", "12899", "01400", "00001", "00054", "01653", "28001", "00942", "03113", "00020"]) {
      expect(RULES.filter((r) => r.id !== "ORA" && r.test.test(`ORA-${n}: x`)), n).toHaveLength(1);
    }
  });
  it("断られた列: 整数の桁が大きい順、日時は除く。名指しがあればそれ", () => {
    const refused = auditLine(edit(), "k").refused;
    const list = candidates(refused, "numbers");
    expect(list.map((c) => [c.column, c.digits, c.first])).toEqual([["PIXEL_X", 6, true], ["PIXEL_Y", 4, false], ["LON", 3, false], ["COUNT", 1, false]]);
    expect(candidates(refused, "chars", "note")).toEqual([{ column: "NOTE", value: 12, digits: 2, rows: 1, first: true }]);
    expect([0, 0.5, 9.99, -157587.99, 1e21].map(wholeDigits)).toEqual([0, 0, 1, 6, 22]);
  });
});

describe("突き合わせとまとめ", () => {
  it("断られた保存とサーバーの行を結び、原因ごとにまとめる", () => {
    const b = build(inputs());
    expect(b.groups).toHaveLength(1);
    const g = b.groups[0];
    expect([g.cause.id, g.table, g.times, g.rows, g.people, g.server, g.serverOnly]).toEqual(["ORA-01438", "TBL_OBSERVATION", 1, 1, ["tsudo"], 1, false]);
    expect(g.failures[0].because).toEqual(["同じサービス", "同じ人", "文に表の名前あり", "保存・データベースのエラー", "保存中の時刻"]);
    expect(spanText(g)).toBe("12-24 11:41");
    const text = detailText(g.failures[0], g);
    expect(text).toContain("→ PIXEL_X = 157,587.99（整数 6 桁）");
    expect(text).toContain("ArcGIS Server のログ（同じサービス・同じ人");
  });
  it("サーバーの時計が 42 秒進んでいても、直して結ぶ", () => {
    const b = build(inputs({ servers: [{ rows: [said({ ms: T - 200 + 42_000 })], host: "gis.example", offset: { seconds: 42, within: 0.3, answers: 9 } }], ahead: { "gis.example": 42 } }));
    const s = b.groups[0].failures[0].server[0];
    expect([s.at, s.raw, s.sure]).toEqual([T - 200, T + 41_800, true]);
    // 差が不明なら、書かれたままの時刻で、広めに見る
    const c = build(inputs({ servers: [{ rows: [said({ ms: T - 200 + 42_000 })], host: "gis.example", offset: null }], ahead: {} }));
    expect(c.groups[0].server).toBe(1);
    expect(c.lines.find((l) => l.side === "server")!.sure).toBe(false);
  });
  it("別のサービス・別の人・別のサーバー・遠い時刻の行は結ばない", () => {
    for (const over of [{ source: "Mikage/Requests.MapServer" }, { user: "other" }, { ms: T + 60_000 }, { ms: T - 60_000 }]) {
      const b = build(inputs({ servers: [{ rows: [said({ message: "x", ...over })], host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
      expect(b.groups[0].server, JSON.stringify(over)).toBe(0);
    }
    const b = build(inputs({ servers: [{ rows: [said()], host: "other.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    expect(b.groups.map((g) => [g.server, g.serverOnly])).toEqual([[0, false], [0, true]]);
  });
  it("時刻が近いだけの行は結ばない（サービスも人も分からない）", () => {
    const b = build(inputs({ servers: [{ rows: [said({ source: "Server", user: "", message: "ディスクの空き" })], host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    expect(b.groups[0].server).toBe(0);
  });
  it("同じ要求（requestID）のほかの行も。1 行は、いちばん合う失敗 1 つにだけ", () => {
    const rows = [said(), said({ ms: T - 190, level: "WARNING", source: "Rest", user: "", message: "続き", code: "2" })];
    const b = build(inputs({ audits: [{ rows: [edit(), edit({ ms: T + 900, seq: 6 })], clocks: [] }], servers: [{ rows, host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    expect([...b.failures.values()].map((f) => f.server.length)).toEqual([2, 0]);
  });
  it("続けて断られた保存には、サーバーの行が 1 つずつ渡る", () => {
    const rows = [0, 3, 6].map((d, i) => edit({ ms: T + d, seq: 10 + i }));
    const lines = [0, 3, 6].map((d) => said({ ms: T - 1 + d, request: `r${d}` }));
    const b = build(inputs({ audits: [{ rows, clocks: [] }], servers: [{ rows: lines, host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    expect(b.groups.map((g) => [g.cause.id, g.times, g.server])).toEqual([["ORA-01438", 3, 3]]);
  });
  it("ほかの PC の時計も直す（その PC が記録したサーバーとの差から）", () => {
    // PC02 は 10 秒遅れ: サーバーが 10 秒進んで見えている
    const rows = [edit({ computer: "PC02", session: "b", ms: T - 10_000 })];
    const clock: AuditRow = { ms: T - 60_000, computer: "PC02", session: "b", kind: "session", action: "clock", detail: { offsets: { "gis.example": 10 } } };
    const b = build(inputs({ audits: [{ rows, clocks: [clock] }] }));
    expect(b.lines.find((l) => l.side === "mikage")).toMatchObject({ at: T, raw: T - 10_000, sure: true });
    expect(b.groups[0].server).toBe(1);
    expect(build(inputs({ audits: [{ rows, clocks: [] }] })).lines.find((l) => l.side === "mikage")!.sure).toBe(false);
  });
  it("保存の失敗に続いて画面に出た知らせは数えない。この PC と共有フォルダの同じ行は 1 つ", () => {
    const echo: AuditRow = { ms: T + 300, user: "tsudo", computer: "PC01", session: "a", seq: 6, kind: "error", action: "message", result: "error", detail: { level: "critical" }, error: "観測記録の保存に失敗［E305］: 理由" };
    const other: AuditRow = { ...echo, ms: T + 400, seq: 7, error: "雲量の予報を取得できない" };
    const b = build(inputs({ audits: [{ rows: [edit(), echo, other], clocks: [] }, { rows: [edit(), echo, other], clocks: [] }] }));
    expect(b.lines.filter((l) => l.side === "mikage")).toHaveLength(3);
    expect(b.echo.size).toBe(1);
    expect(b.groups.map((g) => [g.cause.title, g.times])).toEqual([["雲量の予報を取得できない", 1], ["数値が列の桁数を超過", 1]]);
    // MIKAGE の新しい言い方（サーバーが保存を拒否）も、前の言い方（受け付けない）も、続いた知らせ
    for (const error of ["サーバーが保存を拒否", "サーバーが保存を受け付けない"]) expect(build(inputs({ audits: [{ rows: [edit(), { ...echo, error }], clocks: [] }] })).echo.size).toBe(1);
  });
  it("繰り返しは回数に。MIKAGE の記録のないサーバーのエラーは「サーバーのみ」（原因の分かるものだけ）", () => {
    const b = build(inputs({
      audits: [{ rows: [{ ms: T, session: "a", seq: 1, computer: "PC01", user: "u", kind: "error", action: "log", result: "error", error: "だめ", detail: { repeated: 7 } }], clocks: [] }],
      servers: [{ rows: [said(), said({ ms: T + 1, message: "よく分からない", request: "r2" })], host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }],
    }));
    expect(b.groups.map((g) => [g.cause.id, g.table, g.times, g.serverOnly])).toEqual([["text:だめ", "", 7, false], ["ORA-01438", "TBL_OBSERVATION", 1, true]]);
  });
  it("成功した操作は失敗に数えず、時刻順に並ぶ", () => {
    const ok = edit({ result: "ok", error: "", seq: 1, ms: T - 5000, detail: {} });
    const b = build(inputs({ audits: [{ rows: [edit(), ok], clocks: [] }] }));
    expect(b.lines.map((l) => l.level)).toEqual(["info", "error", "error"]);
    expect(b.groups).toHaveLength(1);
  });
  it("たくさんの行でも待たせない", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => edit({ seq: i, ms: T + i * 1000 }));
    const server = Array.from({ length: 20000 }, (_, i) => said({ ms: T + i * 250, request: `r${i}` }));
    const began = performance.now();
    const b = build(inputs({ audits: [{ rows, clocks: [] }], servers: [{ rows: server, host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    expect(b.groups[0].times).toBe(5000);
    expect(performance.now() - began).toBeLessThan(4000);
  });
});

describe("画面の言葉", () => {
  it("印はデータベースの番号とエラーコードだけ。表の分からない失敗はサービスの名前（大文字・小文字のまま）", () => {
    expect(["ORA-01438", "E305", "WAIT", "text:だめ"].map((id) => badgeOf({ id }))).toEqual(["ORA-01438", "E305", "", ""]);
    expect(build(inputs({ tableOf: () => "" })).groups[0].table).toBe("Mikage/Observations/0");
  });
});

describe("期間と SQL の表", () => {
  it("期間は新しい日から 1 日ずつ", () => {
    const day = 86_400_000;
    expect(pieces(0, 2.5 * day)).toEqual([[1.5 * day, 2.5 * day], [0.5 * day, 1.5 * day], [0, 0.5 * day]]);
  });
  it("LOGS の行: 列の数・原因・送った列・失敗の番号", () => {
    const b = build(inputs());
    const rows = b.lines.map((l) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c.name, logRow(l, b)[i]])));
    expect(logRow(b.lines[0], b)).toHaveLength(LOG_COLUMNS.length);
    expect(rows.map((r) => [r.SIDE, r.ORA, r.CAUSE])).toEqual([["server", "ORA-01438", "数値が列の桁数を超過"], ["mikage", null, "数値が列の桁数を超過"]]);
    expect(rows[1]).toMatchObject({ TIME: "2026-12-24 11:41:07.900", TABLE_NAME: "TBL_OBSERVATION", ROW_COUNT: 1, ELAPSED_MS: 400, CODE: "E305", CLOCK_SURE: 1 });
    expect(rows[1].REFUSED_COLUMNS).toBe("PIXEL_X,PIXEL_Y,LON,SHOT_AT,COUNT");
    expect(rows[0].FAILURE_ID).toBe(rows[1].FAILURE_ID);
    expect(serverLine(said(), "x").level).toBe("error");
  });
});

describe("Web（統合データ分析）の行", () => {
  const web = (over: Partial<AuditRow> = {}): AuditRow => edit({
    ms: T + 2000, seq: 9, kind: "error", action: "web-read", target: URL_OBS, result: "error", count: null, error: "Unable to perform query.",
    detail: { page: "統合データ分析", screen: "ダッシュボード「朝の確認」", panels: ["観測の推移", "観測の地図"], ms: 300, at: new Date(T).toISOString() }, ...over,
  });
  it("起きた時刻（detail.at）で並べ、サーバーのログと結ぶ", () => {
    const b = build(inputs({ audits: [{ rows: [web()], clocks: [] }], servers: [{ rows: [said({ ms: T - 100, message: "Unable to perform query. ORA-00942" })], host: "gis.example", offset: { seconds: 0, within: 0.3, answers: 9 } }] }));
    const [f] = [...b.failures.values()];
    expect(f.line.at).toBe(T);
    expect(f.server).toHaveLength(1);
    expect(f.because).toEqual(["同じサービス", "同じ人", "同じ時刻"]);
    expect([sideWord(f.line), whatOf(f.line), f.table]).toEqual(["Web", "エラー（サーバーの読み込み）", "TBL_OBSERVATION"]);
    expect(detailText(f, null)).toContain("出力元: Web（統合データ分析） ダッシュボード「朝の確認」 ▸ 観測の推移、観測の地図");
    const row = Object.fromEntries(LOG_COLUMNS.map((c, i) => [c.name, logRow(f.line, b)[i]]));
    expect(row).toMatchObject({ SIDE: "web", SCREEN: "ダッシュボード「朝の確認」", PANEL: "観測の推移、観測の地図", FAILURE_ID: f.line.key });
  });
  it("ページからの保存は MIKAGE の保存のまま「Web」。公開・計算・開いたダッシュボードは保存と数えない", () => {
    const detail = { page: "統合データ分析" };
    const lines = [edit({ detail: { ...detail, failed: 1 } }), web({ kind: "edit", action: "web-daily", target: "https://gis.example/arcgis/rest/services/M/Daily/GPServer/DailyPlan", detail }),
      web({ kind: "open", action: "web-dashboard", target: "朝の確認", result: "ok", error: "", detail }), web({ kind: "export", action: "web-sql", target: "a.csv", result: "ok", error: "", detail })].map((r) => auditLine(r, "k"));
    expect(lines.map((l) => [sideWord(l), whatOf(l), l.rows, l.level])).toEqual([
      ["Web", "保存（追加）", 1, "error"], ["Web", "日次の計算", 0, "error"], ["Web", "ダッシュボードを開く", 0, "info"], ["Web", "ファイル出力（SQL・SPARQL の結果）", 0, "info"]]);
    expect(sideWord(auditLine(edit(), "k"))).toBe("MIKAGE");
  });
});
