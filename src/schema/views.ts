// MIKAGE のビュー（tools/arcgis/dashboard_views_oracle.sql の VW_*）のもとの表（表の定義の JSON の views）。DOM なし。
import SCHEMA from "./mikage-schema.json";

const VIEWS = SCHEMA.views as Record<string, string[]>;

/** ビューのもとの表とビュー（ビューのビューもたどる）。 */
export function sourcesOfView(view: string): string[] {
  const out = new Set<string>();
  const add = (v: string) => {
    for (const x of VIEWS[v] ?? []) {
      if (out.has(x)) continue;
      out.add(x);
      add(x);
    }
  };
  add(view);
  return [...out];
}

/** ビューのもとの表だけ（途中のビューは除く）。 */
export const tablesOfView = (view: string): string[] => sourcesOfView(view).filter((x) => !VIEWS[x]);

/** この表（種類）をもとにするビュー。 */
export const viewsUsing = (kind: string): string[] => Object.keys(VIEWS).filter((v) => sourcesOfView(v).includes(kind));

/** 設定ファイルの analysisTables の表が、MIKAGE のどのビューか（表の名前・題名・レイヤーの名前から。「MIKAGE.VW_…」「VW_…_2」も）。 */
export function viewNamed(names: string[]): string {
  for (const n of names) {
    const v = n.toUpperCase().match(/VW_[A-Z0-9_]+/)?.[0].replace(/_\d+$/, "");
    if (v && VIEWS[v]) return v;
  }
  return "";
}
