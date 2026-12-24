// 公開の窓: 試し実行が通った組み立てを ArcGIS Enterprise の Web ツールとして公開する。
//   1. MIKAGE が ArcGIS Pro で .sd を作る（mikage/etl/stage。データストアの点検・ツールを 1 回動かす（書き込みなし）・上書きは Replacement）
//   2. このページが .sd をサーバーへ上げ、Publish Service Definition で公開し、ポータルのアイテムをグループに共有（etl/publish.ts）
// 公開のあとは URL と、呼び出し用の PowerShell（タスク スケジューラ用）・curl の例。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangleIcon, CheckIcon, CircleIcon, CopyIcon, DownloadIcon, XIcon } from "lucide-react";
import { signal } from "@preact/signals-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../core/esri.js";
import { operate } from "../core/web-log";
import { saveText } from "../export/save";
import * as api from "./api";
import { PARAM_TYPES, defaultText, nodeLabel, paramKey, toolName, WRITE_MODES, type Pipeline } from "./model";
import * as pub from "./publish";
import { commandLine, curlExample, powershell, type CallSpec } from "./script";
import * as st from "./state";
import { Choice, Row, Select, Text, Tick } from "./Fields";

export const publishOpen = signal(false);

/** この画面を開いているあいだ覚えておく公開の設定（組み立ての名前ごと。ブラウザには残さない）。 */
interface Chosen {
  name: string;
  folder: string;
  groups: string[];
  sync: boolean;
}
const chosen = new Map<string, Chosen>();

type StepState = "wait" | "run" | "done" | "fail";
const STEPS: [string, string][] = [
  ["stage", ".sd を作る（MIKAGE・ArcGIS Pro。ツールを 1 回動かす、書き込みなし）"],
  ["upload", ".sd をサーバーへ上げる"],
  ["publish", "Web ツールとして公開"],
  ["share", "グループに共有"],
];

interface Access {
  state: "loading" | "ready" | "needToken" | "none";
  portal: string;
  why: string;
  session: pub.Session | null;
  /** MIKAGE が統合 Windows 認証で出したトークンか（呼び出し用スクリプトも Windows 認証で取る）。 */
  windows: boolean;
}

interface PortalInfo {
  user: string;
  groups: pub.Group[];
  privileges: string[];
  servers: pub.Server[];
}

/** 公開の窓を開いたとき: ポータルとトークン（MIKAGE）→ 利用者・グループ・サーバー。 */
function usePortal(open: boolean) {
  const [access, setAccess] = useState<Access>({ state: "loading", portal: "", why: "", session: null, windows: false });
  const [info, setInfo] = useState<PortalInfo | null>(null);
  const [error, setError] = useState("");
  const load = async (session: pub.Session) => {
    setError("");
    try {
      const [me, servers] = await Promise.all([pub.whoAmI(session), pub.federatedServers(session)]);
      setInfo({ ...me, servers });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (!open) return;
    setInfo(null);
    setError("");
    setAccess({ state: "loading", portal: "", why: "", session: null, windows: false });
    void (async () => {
      try {
        const a = await api.portalAccess();
        if (!a.portal) return setAccess({ state: "none", portal: "", why: a.why || st.places.peek()?.portalWhy || "公開先のポータルがない（設定ファイルの spatialEtl.portal）", session: null, windows: false });
        if (!a.token && a.why) return setAccess({ state: "needToken", portal: a.portal, why: a.why, session: null, windows: false });
        const session = { portal: a.portal, token: a.token, user: a.user, expires: a.expires };
        setAccess({ state: "ready", portal: a.portal, why: "", session, windows: Boolean(a.token) });
        await load(session);
      } catch (e) {
        setAccess({ state: "none", portal: "", why: (e as Error).message, session: null, windows: false });
      }
    })();
  }, [open]);
  const usePasted = (token: string) => {
    const session = { portal: access.portal, token, user: "", expires: 0 };
    setAccess({ ...access, state: "ready", session, windows: false });
    void load(session);
  };
  /** トークンが断られたとき: MIKAGE に聞き直す（貼り付けたものは聞き直せない）。 */
  const renew = async (): Promise<pub.Session | null> => {
    if (!access.windows) return null;
    const a = await api.portalAccess(true);
    if (!a.token) return null;
    const session = { portal: a.portal, token: a.token, user: a.user, expires: a.expires };
    setAccess((x) => ({ ...x, session }));
    return session;
  };
  return { access, info, error, usePasted, renew };
}

export function PublishDialog() {
  const open = publishOpen.value;
  if (!open) return null;
  return <PublishInner />;
}

function PublishInner() {
  const p = st.pipeline.value;
  const last = st.lastTry.value;
  const { access, info, error, usePasted, renew } = usePortal(true);
  const before = chosen.get(p.name);
  const [name, setName] = useState(before?.name ?? toolName(p.name));
  const [serverUrl, setServerUrl] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [folder, setFolder] = useState(before?.folder ?? "MIKAGE_ETL");
  const [version, setVersion] = useState(0);
  const [groups, setGroups] = useState<string[]>(before?.groups ?? []);
  const [sync, setSync] = useState(before?.sync ?? false);
  const [exists, setExists] = useState<boolean | null>(null);
  const [steps, setSteps] = useState<Record<string, StepState>>({});
  const [stepNote, setStepNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [done, setDone] = useState<{ url: string; item: string; notShared: string[] } | null>(null);
  const [pasted, setPasted] = useState("");
  const stopRef = useRef(false);

  const session = access.session;
  useEffect(() => {
    if (info?.servers.length && !serverUrl) setServerUrl(info.servers[0].url);
  }, [info, serverUrl]);
  useEffect(() => {
    if (!session || !serverUrl) return;
    void pub.serverFolders(session, serverUrl).then(setFolders).catch(() => setFolders([]));
    void pub.serverVersion(session, serverUrl).then(setVersion);
  }, [session, serverUrl]);
  // 同じ名前の Web ツールがあるか（名前・フォルダを変えたら聞き直す）
  useEffect(() => {
    if (!session || !serverUrl || !/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
      setExists(null);
      return;
    }
    setExists(null);
    const t = setTimeout(() => void pub.toolExists(session, serverUrl, folder, name).then(setExists).catch(() => setExists(null)), 400);
    return () => clearTimeout(t);
  }, [session, serverUrl, folder, name]);

  const nameOk = /^[A-Za-z][A-Za-z0-9_]{0,119}$/.test(name);
  const folderOk = folder === "" || /^[A-Za-z0-9_]+$/.test(folder);
  const warns = st.warnings.value;
  const canPub = info ? pub.canPublish(info.privileges) : null;
  const url = serverUrl ? pub.toolUrl(serverUrl, folder, name) : "";
  const writes = p.nodes.filter((n) => n.kind === "write");
  const ready = Boolean(session && info && serverUrl && nameOk && folderOk && st.tryPassed.value && !warns.length && canPub !== false && !busy && !done);
  const call: CallSpec = { tool: url, portal: session?.token ? access.portal : "", windows: access.windows, sync, name };

  const runSteps = async () => {
    if (!session) return;
    setBusy(true);
    setFailure("");
    setWarnings([]);
    stopRef.current = false;
    const mark = (k: string, s: StepState, note = "") => {
      setSteps((x) => ({ ...x, [k]: s }));
      setStepNote((x) => ({ ...x, [k]: note }));
    };
    let s = session;
    /** トークンが断られたら 1 度だけ聞き直してやり直す。 */
    const again = async <T,>(f: (x: pub.Session) => Promise<T>): Promise<T> => {
      try {
        return await f(s);
      } catch (e) {
        if (e instanceof pub.PublishError && (e.code === 498 || e.code === 499)) {
          const n = await renew();
          if (n) {
            s = n;
            return f(s);
          }
        }
        throw e;
      }
    };
    let step = "stage";
    /** 失敗ではなく、途中で閉じた。 */
    const stopped = () => stopRef.current;
    const publish = async () => {
      mark("stage", "run");
      const job = await api.startStage(p, {
        name, folder, summary: p.description || p.name, tags: "MIKAGE,空間ETL", sync, overwrite: exists === true,
      });
      const staged = await api.follow<api.StageAnswer>(job, (j) => {
        const lastLine = j.progress?.at(-1);
        mark("stage", "run", lastLine ? `${lastLine.label}${lastLine.state === "running" ? "…" : ""}` : `${Math.round(j.seconds ?? 0)} 秒`);
      }, () => stopRef.current);
      setWarnings(staged?.warnings ?? []);
      mark("stage", "done", staged?.size ? `${Math.max(1, Math.round(staged.size / 1024))} KB` : "");
      const sd = await api.sdFile(job);
      step = "upload";
      mark("upload", "run");
      const itemId = await again((x) => pub.uploadSd(x, serverUrl, sd, `${name}.sd`));
      mark("upload", "done");
      step = "publish";
      mark("publish", "run");
      const result = await again((x) => pub.publishSd(x, serverUrl, itemId, { overwrite: exists === true, version, expectedUrl: url }, (state) => {
        mark("publish", "run", { esriJobSubmitted: "受け付け", esriJobWaiting: "順番待ち", esriJobExecuting: "公開中" }[state] ?? state);
      }));
      mark("publish", "done");
      step = "share";
      let item = "";
      let notShared: string[] = [];
      mark("share", "run");
      const found = await again((x) => pub.findItem(x, result.url, info?.user ?? x.user));
      if (found) {
        item = pub.itemPage(access.portal, found.id);
        if (groups.length) notShared = await again((x) => pub.shareItem(x, found, groups));
        mark("share", notShared.length ? "fail" : "done", groups.length ? (notShared.length ? `共有できなかったグループ ${notShared.length}` : `${groups.length} グループ`) : "共有するグループなし（自分だけ）");
      } else {
        mark("share", "fail", "ポータルのアイテムが見つからない（ポータルのコンテンツで共有する）");
      }
      setDone({ url: result.url, item, notShared });
      chosen.set(p.name, { name, folder, groups, sync });
      status(`Web ツールを公開した: ${name}`);
    };
    try {
      await operate("web-publish", url, publish, stopped);
    } catch (e) {
      mark(step, "fail");
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (busy) {
      stopRef.current = true;
      return;
    }
    publishOpen.value = false;
  };

  const saveScript = () => {
    saveText(`run_etl_${name}.ps1`, "\uFEFF" + powershell(p, call), "text/plain", { what: "web-etl", used: null });
  };

  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-5xl" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>Web ツールとして公開</DialogTitle>
          <DialogDescription>
            ArcGIS Pro の Python で試しに 1 回動かし（書き込みなし）、その結果から Web ツールを作ってポータルに共有する。同じ名前は上書き。
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[70vh] grid-cols-1 gap-6 overflow-auto md:grid-cols-2">
          <div className="flex flex-col gap-1">
            <AccessBox access={access} error={error} user={info?.user ?? ""} pasted={pasted} setPasted={setPasted} usePasted={usePasted} />
            <Row label="Web ツールの名前（英数字と _）">
              <Text label="Web ツールの名前" value={name} onCommit={(v) => setName(v.trim())} mono />
              {!nameOk ? <span className="text-xs text-destructive">英字で始め、英数字と _ だけ</span> : null}
            </Row>
            {info && info.servers.length > 1 ? (
              <Row label="サーバー（フェデレーション）">
                <Select label="サーバー" value={serverUrl} onChange={setServerUrl} options={info.servers.map((x) => [x.url, `${x.name}${x.func ? `（${x.func}）` : ""}${x.hosted ? "・ホスティング" : ""}`])} />
              </Row>
            ) : null}
            <Row label="サーバーのフォルダ" note="空ならルート。ないフォルダは公開のときにできる">
              <Text label="サーバーのフォルダ" value={folder} onCommit={(v) => setFolder(v.trim())} mono options={folders.map((f) => ({ value: f }))} />
              {!folderOk ? <span className="text-xs text-destructive">英数字と _ だけ</span> : null}
            </Row>
            <Row label="共有するグループ（なしは自分だけ）">
              {info ? (
                info.groups.length ? (
                  <div className="flex max-h-32 flex-col gap-1 overflow-auto rounded-md border px-2 py-1.5" role="group" aria-label="共有するグループ">
                    {info.groups.map((g) => (
                      <Tick key={g.id} checked={groups.includes(g.id)} onChange={(on) => setGroups(on ? [...groups, g.id] : groups.filter((x) => x !== g.id))}>{g.title}</Tick>
                    ))}
                  </div>
                ) : <Note>入っているグループがない</Note>
              ) : <Note>{session ? "ポータルに問い合わせ中…" : "—"}</Note>}
            </Row>
            <Row label="実行のしかた">
              <Choice label="実行のしかた" value={sync ? "sync" : "async"} onChange={(v) => setSync(v === "sync")} options={[["async", "非同期（ジョブ）"], ["sync", "同期（すぐ終わるもの）"]]} />
            </Row>
            <ParamsTable p={p} />
            <Note>ほかの設定は Web ツールの中に固定。変えるときは組み立てを直して、試し実行し、同じ名前で公開し直す。</Note>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-semibold">公開の前の点検</h4>
            <ul className="flex flex-col gap-1 text-sm" aria-label="公開の前の点検">
              <Check ok={st.tryPassed.value} text={last && st.tryPassed.value ? `試し実行: ${Object.keys(last.answer.nodes ?? {}).length} 部品とも成功（${last.answer.seconds ?? "?"} 秒）` : "試し実行が今の組み立てで通っていない"} />
              {warns.map((w, i) => <Check key={i} ok={false} text={`${w.message}（公開では止まる）`} />)}
              <Check ok={canPub !== false} warn={canPub === null} text={canPub === false ? "このポータルの利用者に「サーバー サービスの公開」の権限がない" : canPub === null ? "公開の権限は公開のときに分かる" : "公開の権限あり（サーバー サービスの公開）"} />
              {exists === true ? <Check ok warn text={`同じ名前の Web ツールがある: 上書きする${version && version < 11.5 ? "（11.3 は .sd の種類 Replacement で上書き）" : ""}`} /> : null}
              {writes.map((n) => {
                const a = last?.answer.nodes?.[n.id];
                const t = (n.target ?? {}) as Record<string, unknown>;
                const mode = WRITE_MODES.find(([k]) => k === n.mode)?.[1].replace(/（.*$/, "");
                const where = t.type === "sde" ? `SDE の ${t.name}` : t.type === "file" ? `ファイル ${t.name}.${t.format}` : `Web ツールの出力（${t.format}）`;
                return <Check key={n.id} ok warn={n.mode === "replace" && t.type !== "result"} text={`${nodeLabel(n)}: ${where}${mode && t.type !== "result" ? ` に毎回「${mode}」` : ""}${a?.count !== undefined ? `（試しでは ${a.count} 行）` : ""}`} />;
              })}
              <Check ok warn text="SDE の接続と共有フォルダがサーバーのデータストアに登録済みかは、.sd を作るときに MIKAGE が点検（未登録ならそこで止まる）" />
            </ul>
            {warnings.length ? <Notice tone="warn">{`.sd を作ったときの注意:\n${warnings.join("\n")}`}</Notice> : null}
            {Object.keys(steps).length ? (
              <ol className="flex flex-col gap-1 rounded-md border p-2 text-sm" aria-label="公開の進み">
                {STEPS.map(([k, label]) => (
                  <li key={k} className="flex items-center gap-2">
                    <StepIcon s={steps[k] ?? "wait"} />
                    <span className={cn(steps[k] === "fail" && "text-destructive")}>{label}</span>
                    {stepNote[k] ? <span className="text-xs text-muted-foreground">{stepNote[k]}</span> : null}
                  </li>
                ))}
              </ol>
            ) : null}
            {failure ? <Notice tone="bad">{failure}</Notice> : null}
            <h4 className="mt-1 text-sm font-semibold">公開したあと（外からの呼び方）</h4>
            <Row label="URL">
              <Code text={url ? `${url}/Run` : "（サーバーが決まると出る）"} />
            </Row>
            {done?.item ? <a className="text-xs text-primary underline" href={done.item} target="_blank" rel="noreferrer">ポータルのアイテムを開く</a> : null}
            <Row label="タスク スケジューラ（PowerShell。ファイルに保存して登録）">
              <Code text={`${commandLine(p, name)}\n  → トークンを取る → ${sync ? "execute" : "submitJob → 終わるまで待つ"} → 件数とメッセージをログに、失敗なら終了コード 1`} />
            </Row>
            <Row label="curl の例"><Code text={url ? curlExample(p, call) : ""} /></Row>
          </div>
        </div>
        <DialogFooter className="items-center sm:justify-between">
          <Button variant="outline" disabled={!url} onClick={saveScript}><DownloadIcon />呼び出し用のスクリプトを保存…</Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={close}>{busy ? "取り消す" : "閉じる"}</Button>
            <Button disabled={!ready} onClick={() => void runSteps()}>{busy ? <Spinner /> : null}{done ? "公開した" : exists ? "上書きで公開する" : "公開する"}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccessBox({ access, error, user, pasted, setPasted, usePasted }: {
  access: Access; error: string; user: string; pasted: string; setPasted: (v: string) => void; usePasted: (t: string) => void;
}) {
  if (access.state === "loading") return <Note className="flex items-center gap-1"><Spinner className="size-3" />公開先のポータルを MIKAGE に問い合わせ中…</Note>;
  if (access.state === "none") return <Notice quiet tone="bad">{access.why}</Notice>;
  if (access.state === "needToken") {
    return (
      <div className="flex flex-col gap-1 rounded-md border p-2">
        <div className="text-sm">ポータル <b>{access.portal}</b> のトークンを貼り付け</div>
        <Note>{access.why}。ポータルにブラウザでサインインし、発行したトークンを貼り付ける（このページを閉じると消える）。</Note>
        <Textarea aria-label="ポータルのトークン" rows={2} value={pasted} onChange={(e) => setPasted(e.target.value)} />
        <Button size="sm" className="self-end" disabled={!pasted.trim()} onClick={() => usePasted(pasted.trim())}>このトークンを使う</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Note>公開先: {access.portal}{user ? `（${user} でサインイン）` : ""}</Note>
      {error ? <Notice tone="bad">{error}</Notice> : null}
    </div>
  );
}

function ParamsTable({ p }: { p: Pipeline }) {
  return (
    <Row label="実行時の値（Web ツールの入力）">
      {p.params.length ? (
        <table className="w-full text-sm" aria-label="Web ツールの入力">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="font-normal">名前</th><th className="font-normal">入力の名前</th><th className="font-normal">種類</th><th className="font-normal">既定</th></tr></thead>
          <tbody>
            {p.params.map((x, k) => (
              <tr key={x.name} className="border-t">
                <td className="py-0.5">{x.label || x.name}</td>
                <td className="font-mono text-xs">{paramKey(p, k)}</td>
                <td>{PARAM_TYPES.find(([t]) => t === x.type)?.[1]}</td>
                <td>{defaultText(x)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <Note>なし（いつも同じに動く）</Note>}
    </Row>
  );
}

function Check({ ok, warn, text }: { ok: boolean; warn?: boolean; text: ReactNode }) {
  return (
    <li className="flex items-start gap-1.5">
      {!ok ? <XIcon className="mt-0.5 size-4 shrink-0 text-destructive" /> : warn ? <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-warning" /> : <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" />}
      <span>{text}</span>
    </li>
  );
}

function StepIcon({ s }: { s: StepState }) {
  if (s === "run") return <Spinner className="size-4" />;
  if (s === "done") return <CheckIcon className="size-4 text-success" />;
  if (s === "fail") return <XIcon className="size-4 text-destructive" />;
  return <CircleIcon className="size-4 text-muted-foreground" />;
}

function Code({ text }: { text: string }) {
  const copy = useMemo(() => () => void navigator.clipboard?.writeText(text).then(() => status("写した")), [text]);
  return (
    <div className="group relative">
      <pre className="overflow-x-auto rounded-md bg-slate-900 px-3 py-2 font-mono text-xs break-all whitespace-pre-wrap text-slate-50">{text}</pre>
      {text ? <Button variant="ghost" size="icon-xs" className="absolute top-1 right-1 text-slate-300 opacity-0 group-hover:opacity-100" title="写す" aria-label="写す" onClick={copy}><CopyIcon /></Button> : null}
    </div>
  );
}
