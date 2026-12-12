// 点の記号（形・色・絵）を小さく出す（凡例・一覧）。
import { iconMarkup, type IconSpec } from "@/icons/icons";
import { kindColor, kindNow } from "@/icons/picker";
import { cn } from "@/lib/utils";

/** 記号（icons.ts の SVG）。<i> で包む（行の名前の <span> と分けて探せるように）。 */
export function Ico({ icon, color, size = 14, className }: { icon: IconSpec; color: string; size?: number; className?: string }) {
  return <i className={cn("icoWrap inline-flex shrink-0 items-center not-italic", className)} dangerouslySetInnerHTML={{ __html: iconMarkup(icon, color, size) }} />;
}

/** 種類の記号（ネットワーク図の種類ごとのアイコン）。 */
export function KindIcon({ kind, size = 14 }: { kind: string; size?: number }) {
  return <Ico icon={kindNow(kind)} color={kindColor(kind)} size={size + 2} />;
}
