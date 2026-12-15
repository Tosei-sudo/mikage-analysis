import { afterEach, describe, expect, it } from "vitest";
import { clockText, dayText, isMidnight, mark, msAt, msOfText, setZone, timeText, valueText, zoneName } from "../../src/core/zone";

// 時刻の表示（MIKAGE の個人設定「時刻の表示」: 日本時間・UTC、tsudo 2026-12-15）。
const T = Date.UTC(2026, 11, 15, 1, 23, 45, 678); // 10:23:45 日本時間

describe("時刻の表示", () => {
  afterEach(() => setZone("jst"));

  it("既定は日本時間（PC の時刻ではない）で、印なし", () => {
    expect(zoneName.value).toBe("jst");
    expect(timeText(T)).toBe("2026-12-15 10:23");
    expect(timeText(T, true)).toBe("2026-12-15 10:23:45");
    expect(clockText(T)).toBe("10:23");
    expect(mark()).toBe("");
  });

  it("MIKAGE が UTC なら UTC で、画面の日時の後ろに UTC。表の値（SQL の文字）には付けない", () => {
    setZone("utc");
    expect(timeText(T, true)).toBe("2026-12-15 01:23:45 UTC");
    expect(clockText(T)).toBe("01:23 UTC");
    expect(valueText(T)).toBe("2026-12-15 01:23:45");
    expect(dayText(Date.UTC(2026, 11, 14, 20))).toBe("2026-12-14");
    setZone("jst");
    expect(dayText(Date.UTC(2026, 11, 14, 20))).toBe("2026-12-15");
  });

  it("知らない値は日本時間", () => {
    setZone("utc");
    setZone(undefined);
    expect(zoneName.value).toBe("jst");
    setZone("pc");
    expect(zoneName.value).toBe("jst");
  });

  it("文字 → ミリ秒は選んだ時刻で（Z・+09:00・後ろの UTC はその時刻）", () => {
    expect(msOfText("2026-12-15 10:23:45.678")).toBe(T);
    expect(msOfText("2026-12-15")).toBe(Date.UTC(2026, 11, 14, 15));
    expect(msOfText("2026-12-15 01:23:45.678 UTC")).toBe(T);
    expect(msOfText("2026-12-15T01:23:45.678Z")).toBe(T);
    expect(msOfText("2026-12-15T10:23:45.678+09:00")).toBe(T);
    expect(msOfText("2026-02-30")).toBeNull();
    expect(msOfText("きのう")).toBeNull();
    setZone("utc");
    expect(msOfText("2026-12-15 01:23:45.678")).toBe(T);
  });

  it("年月日・時分秒 → ミリ秒、0 時ちょうど", () => {
    expect(msAt(2026, 12, 15, 10, 23, 45, 678)).toBe(T);
    expect(msAt(2026, 12, 15, 24)).toBe(msAt(2026, 12, 16));
    expect(isMidnight(msAt(2026, 12, 15))).toBe(true);
    expect(isMidnight(T)).toBe(false);
    setZone("utc");
    expect(isMidnight(Date.UTC(2026, 11, 15))).toBe(true);
  });
});
