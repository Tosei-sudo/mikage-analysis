// 移動体のフィードへのつなぎ（A14）: WebSocket・Server-Sent Events・定期取得（GeoJSON・JSON）・ArcGIS の Stream Service
// （/StreamServer の説明に WebSocket の URL）。ビューアの moving-feeds.ts と同じ決まり: 大きすぎるメッセージ・1 秒に多すぎる
// メッセージ・JSON でないものは捨てる。WebSocket は切れたら間を延ばしながらつなぎ直す（EventSource は自分でつなぎ直す）。
// ブラウザから直接読む。定期取得で CORS などで直接読めないとき（と相対の URL）だけ、MIKAGE の表示の窓口が中継する（relay）。
import { feedUrl, type FeedConfig, type FieldMap } from "./read";

/** WebSocket・SSE のメッセージの最大（文字）。 */
export const MAX_MESSAGE = 2_000_000;
/** 定期取得の答えの最大（バイト）。 */
export const MAX_POLL = 20_000_000;
/** 1 秒に読むメッセージの最大（ほかは捨てる）。 */
export const MAX_RATE = 500;
/** 定期取得の最短の間隔（秒）。 */
export const MIN_INTERVAL = 2;

export type FeedStatus = "connecting" | "open" | "retrying" | "error" | "closed";
export const FEED_STATUS_LABEL: Record<FeedStatus, string> = { connecting: "接続中…", open: "受信中", retrying: "再接続を待機中", error: "エラー", closed: "切断" };

export interface FeedHandlers {
  onMessage(data: unknown, receivedAt: number): void;
  onStatus(status: FeedStatus, detail?: string): void;
  /** Stream Service の説明の列（トラック ID・時刻）。 */
  onFields?(fields: FieldMap): void;
}

export interface FeedConnection {
  close(): void;
  /** 捨てたメッセージの数。 */
  dropped(): number;
  /** MIKAGE が中継しているか（定期取得）。 */
  relayed(): boolean;
}

function rateLimiter(max: number): () => boolean {
  let second = 0;
  let count = 0;
  return () => {
    const now = Math.floor(Date.now() / 1000);
    if (now !== second) {
      second = now;
      count = 0;
    }
    return ++count <= max;
  };
}

/** 直接読めなかった（CORS・つながらない）か。 */
const unreachable = (e: unknown) => e instanceof TypeError;

/** feed を開く。relay は MIKAGE の中継（定期取得で直接読めないとき。なければ null）。 */
export function connectFeed(feed: FeedConfig, handlers: FeedHandlers, relay: (() => Promise<unknown>) | null = null): FeedConnection {
  let closed = false;
  let dropped = 0;
  let viaMikage = false;
  const allow = rateLimiter(MAX_RATE);
  const take = (text: string) => {
    if (closed) return;
    if (text.length > MAX_MESSAGE || !allow()) return void dropped++;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return void dropped++;
    }
    handlers.onMessage(data, Date.now());
  };
  const cleanups: (() => void)[] = [];
  const connection: FeedConnection = {
    close: () => {
      if (closed) return;
      closed = true;
      for (const c of cleanups) c();
      handlers.onStatus("closed");
    },
    dropped: () => dropped,
    relayed: () => viaMikage,
  };
  const fail = (error: unknown) => !closed && handlers.onStatus("error", error instanceof Error ? error.message : String(error));

  /** つなぎ直す WebSocket（2 秒・4 秒…最大 1 分）。 */
  const socket = (url: string) => {
    let ws: WebSocket | null = null;
    let wait = 2000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const open = () => {
      if (closed) return;
      handlers.onStatus("connecting");
      try {
        ws = new WebSocket(url);
      } catch (error) {
        return fail(error);
      }
      ws.onopen = () => {
        wait = 2000;
        handlers.onStatus("open");
      };
      ws.onmessage = (e) => {
        if (typeof e.data === "string") take(e.data);
        else if (e.data instanceof Blob && e.data.size <= MAX_MESSAGE) void e.data.text().then(take);
        else dropped++;
      };
      ws.onclose = () => {
        if (closed) return;
        handlers.onStatus("retrying", `${Math.round(wait / 1000)} 秒後に再接続`);
        timer = setTimeout(open, wait);
        wait = Math.min(60_000, wait * 2);
      };
    };
    cleanups.push(() => {
      if (timer) clearTimeout(timer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    });
    open();
  };

  const relative = /^\.{0,2}\//.test(feed.url.trim());
  try {
    if (feed.type === "poll") {
      const interval = Math.max(MIN_INTERVAL, feed.interval ?? 10) * 1000;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const controller = new AbortController();
      const url = relative ? "" : feedUrl(feed.url, "poll");
      viaMikage = relative && relay !== null;
      if (relative && !relay) throw new Error("相対の URL は MIKAGE の中継でのみ使用可能（MIKAGE から開く）");
      const direct = async (): Promise<unknown> => {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error(`サーバーからエラー応答（HTTP ${response.status}）`);
        const length = Number(response.headers.get("content-length") ?? 0);
        if (length > MAX_POLL) throw new Error(`応答のサイズが過大（${Math.round(length / 1e6)} MB）`);
        const text = await response.text();
        if (text.length > MAX_POLL) throw new Error("応答のサイズが過大");
        try {
          return JSON.parse(text);
        } catch {
          throw new Error("応答が JSON 以外");
        }
      };
      const poll = async () => {
        try {
          let data: unknown;
          if (viaMikage && relay) data = await relay();
          else {
            try {
              data = await direct();
            } catch (error) {
              if (!unreachable(error) || !relay || closed) throw error;
              // 直接読めない（CORS など）: これからは MIKAGE が中継
              viaMikage = true;
              data = await relay();
            }
          }
          if (closed) return;
          handlers.onStatus("open", viaMikage ? "MIKAGE が中継" : undefined);
          handlers.onMessage(data, Date.now());
        } catch (error) {
          if (closed) return;
          fail(unreachable(error) ? new Error("接続失敗（URL、またはサーバーが CORS を許可しているかを確認）") : error);
        }
        if (!closed) timer = setTimeout(() => void poll(), interval);
      };
      cleanups.push(() => {
        controller.abort();
        if (timer) clearTimeout(timer);
      });
      handlers.onStatus("connecting");
      void poll();
    } else if (relative) throw new Error(`${feed.type === "websocket" ? "WebSocket" : feed.type === "sse" ? "Server-Sent Events" : "Stream Service"} は http(s)・ws(s) で始まる URL のみ`);
    else if (feed.type === "websocket") socket(feedUrl(feed.url, "websocket"));
    else if (feed.type === "sse") {
      handlers.onStatus("connecting");
      const source = new EventSource(feedUrl(feed.url, "sse"));
      source.onopen = () => handlers.onStatus("open");
      source.onmessage = (e) => take(String(e.data));
      source.onerror = () => {
        if (closed) return;
        handlers.onStatus(source.readyState === EventSource.CLOSED ? "error" : "retrying", source.readyState === EventSource.CLOSED ? "接続失敗（URL、またはサーバーが CORS を許可しているかを確認）" : undefined);
      };
      cleanups.push(() => source.close());
    } else {
      handlers.onStatus("connecting");
      void streamSocket(feedUrl(feed.url, "esri-stream"))
        .then(({ ws, fields }) => {
          if (closed) return;
          if (Object.keys(fields).length) handlers.onFields?.(fields);
          socket(ws);
        })
        .catch(fail);
    }
  } catch (error) {
    fail(error);
  }
  return connection;
}

/** ArcGIS の Stream Service の WebSocket と、トラック ID・時刻の列（説明から）。 */
export async function streamSocket(url: string): Promise<{ ws: string; fields: FieldMap }> {
  const info = new URL(url);
  const token = info.searchParams.get("token");
  info.search = "";
  info.searchParams.set("f", "json");
  if (token) info.searchParams.set("token", token);
  let response: Response;
  try {
    response = await fetch(info.href, { cache: "no-store" });
  } catch {
    throw new Error("Stream Service への接続に失敗（URL、またはサーバーが CORS を許可しているかを確認）");
  }
  if (!response.ok) throw new Error(`Stream Service からエラー応答（HTTP ${response.status}）`);
  const json = (await response.json().catch(() => null)) as {
    streamUrls?: { transport?: string; urls?: unknown[]; token?: string }[];
    timeInfo?: { trackIdField?: unknown; startTimeField?: unknown };
    error?: { message?: string };
  } | null;
  if (!json) throw new Error("Stream Service の説明が JSON 以外");
  if (json.error) throw new Error(`Stream Service からエラー応答: ${String(json.error.message ?? "").slice(0, 200)}`);
  const entry = json.streamUrls?.find((s) => s.transport === "ws" && Array.isArray(s.urls) && s.urls.length);
  const base = entry?.urls?.find((u): u is string => typeof u === "string");
  if (!base) throw new Error("Stream Service に WebSocket の URL（streamUrls）なし");
  const ws = new URL(/\/subscribe\/?$/i.test(base) ? base : `${base.replace(/\/+$/, "")}/subscribe`);
  const wsToken = entry?.token ?? (ws.hostname === info.hostname ? token : null);
  if (wsToken) ws.searchParams.set("token", wsToken);
  const fields: FieldMap = {};
  if (typeof json.timeInfo?.trackIdField === "string") fields.id = json.timeInfo.trackIdField;
  if (typeof json.timeInfo?.startTimeField === "string") fields.time = json.timeInfo.startTimeField;
  return { ws: feedUrl(ws.href, "websocket"), fields };
}
