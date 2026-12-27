// まだ中身のない画面。
import { Note } from "@/components/app";

export const Soon = ({ what }: { what: string }) => <Note className="m-auto p-6">{what}は準備中</Note>;
