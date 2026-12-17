// グラフ（ECharts の canvas）の印を押す（印の位置はページの __analysis.chart.markAt で読む）。
import type { Page } from "playwright";

type Win = { __analysis: { chart: { markAt(el: Element, series?: string, index?: number): { x: number; y: number } | null } } };

/** scope の中のグラフが描けるまで待つ。 */
export async function chartReady(page: Page, scope: string, series = "v0", index = 0, timeout = 60_000): Promise<void> {
  await page.waitForFunction(([sc, s, i]) => {
    const el = document.querySelector(`${sc} .echart`);
    return Boolean(el && (window as unknown as Win).__analysis.chart.markAt(el, s as string, i as number));
  }, [scope, series, index] as const, { timeout });
}

/** 印の位置（画面の座標）。 */
export async function markPoint(page: Page, scope: string, series = "v0", index = 0): Promise<{ x: number; y: number }> {
  await chartReady(page, scope, series, index);
  const at = await page.evaluate(([sc, s, i]) => (window as unknown as Win).__analysis.chart.markAt(document.querySelector(`${sc} .echart`)!, s as string, i as number), [scope, series, index] as const);
  if (!at) throw new Error(`印なし: ${scope} ${series} ${index}`);
  return at;
}

/** 印を押す（ctrl で足す）。 */
export async function clickMark(page: Page, scope: string, series = "v0", index = 0, ctrl = false): Promise<void> {
  const at = await markPoint(page, scope, series, index);
  if (ctrl) await page.keyboard.down("Control");
  await page.mouse.click(at.x, at.y);
  if (ctrl) await page.keyboard.up("Control");
}
