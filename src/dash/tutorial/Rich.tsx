// 案内の文（**太字** だけ）。
import { Fragment } from "react";

export function Rich({ text }: { text: string }) {
  return <>{text.split("**").map((t, i) => (i % 2 ? <b key={i}>{t}</b> : <Fragment key={i}>{t}</Fragment>))}</>;
}
