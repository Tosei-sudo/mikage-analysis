// 保存するときに読むもの（PowerPoint の書き出しなど）。読めなかったら、理由を画面の下に出す。
import { status } from "../core/esri.js";
import { part } from "../core/parts";

export async function forSaving<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await part(load);
  } catch (e) {
    status(`保存不可: ${(e as Error).message}`, "bad");
    throw e;
  }
}

/** PowerPoint の書き出し（pptx.ts と PptxGenJS）。 */
export const pptxMaker = (): Promise<typeof import("./pptx")> => forSaving(() => import("./pptx"));
