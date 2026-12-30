// 書く画面の本文の見た目（読む画面 Blocks.tsx と同じ形に）。
export const LOOK = [
  "text-[15px] leading-7 outline-none",
  "[&_h2]:mt-5 [&_h2]:text-base [&_h2]:font-bold [&_h2:first-child]:mt-0 [&_h3]:mt-3 [&_h3]:text-sm [&_h3]:font-bold",
  "[&_p]:my-2 [&_li>p]:my-1 [&_td>p]:my-0 [&_th>p]:my-0 [&_strong]:font-semibold [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2",
  "[&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_hr]:my-3 [&_hr.ProseMirror-selectednode]:ring-2 [&_hr.ProseMirror-selectednode]:ring-ring",
  "[&_table]:my-3 [&_table]:w-full [&_table]:table-fixed [&_table]:border-collapse [&_table]:text-sm",
  "[&_th]:relative [&_th]:border [&_th]:bg-muted [&_th]:px-2.5 [&_th]:py-1.5 [&_th]:text-left [&_th]:align-top [&_th]:font-semibold [&_td]:relative [&_td]:border [&_td]:px-2.5 [&_td]:py-1.5 [&_td]:align-top",
  "[&_.selectedCell]:bg-primary/15 [&_tr.specRow]:bg-muted/40 [&_tr.specRow]:text-muted-foreground [&_tr.specRow]:select-none [&_tr.specRow_small]:ml-1.5 [&_tr.specRow_small]:text-[11px]",
  "[&_td[data-spec]]:before:absolute [&_td[data-spec]]:before:text-muted-foreground [&_td[data-spec]]:before:content-[attr(data-spec)]",
  "[&_div[data-tone]]:my-3 [&_div[data-tone]]:rounded-md [&_div[data-tone]]:border [&_div[data-tone=note]]:border-primary/25 [&_div[data-tone=note]]:bg-accent [&_div[data-tone]]:px-4 [&_div[data-tone]]:py-1.5",
  "[&_div[data-tone=warning]]:border-warning/40 [&_div[data-tone=warning]]:bg-warning/10",
  // 空の段のうすい字（今いる段だけ）
  "[&_.is-empty]:before:pointer-events-none [&_.is-empty]:before:float-left [&_.is-empty]:before:h-0 [&_.is-empty]:before:font-normal [&_.is-empty]:before:text-muted-foreground/70 [&_.is-empty]:before:content-[attr(data-placeholder)]",
].join(" ");
