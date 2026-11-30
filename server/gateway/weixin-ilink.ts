import { randomBytes, randomUUID } from "node:crypto";

export const DEFAULT_WEIXIN_ILINK_BASE_URL = "https://ilinkai.weixin.qq.com";
const ILINK_CHANNEL_VERSION = "1.0.3";
const DEFAULT_POLL_TIMEOUT_MS = 40_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface IlinkQrResponse {
  qrcode: string;
  qrUrl: string;
}

export interface IlinkQrStatusResponse {
  status: "pending" | "scanned" | "confirmed" | "expired";
  botToken: string | null;
  ilinkBotId: string | null;
  ilinkUserId: string | null;
  baseUrl: string | null;
}

export interface IlinkInboundMessage {
  eventId: string;
  messageId: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  contextToken: string;
  timestampMs: number;
}

export interface IlinkGetUpdatesResponse {
  messages: IlinkInboundMessage[];
  nextCursor: string;
}

export interface WeixinIlinkClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  requestTimeoutMs?: number;
  pollTimeoutMs?: number;
}

function normalizeBaseUrl(raw?: string | null): string {
  const value = (raw || process.env.OMB_WEIXIN_ILINK_BASE_URL || DEFAULT_WEIXIN_ILINK_BASE_URL).trim();
  return value.replace(/\/+$/, "");
}

function randomWechatUinHeader(): string {
  const uint32 = randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf8").toString("base64");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function pickString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function mapQrStatus(raw: string | null): "pending" | "scanned" | "confirmed" | "expired" {
  switch ((raw ?? "").toLowerCase()) {
    case "scaned":
    case "scanned":
      return "scanned";
    case "confirmed":
      return "confirmed";
    case "expired":
      return "expired";
    default:
      return "pending";
  }
}

function extractTextFromItems(itemList: unknown): string {
  if (!Array.isArray(itemList)) return "";
  const parts: string[] = [];
  for (const item of itemList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const textItem = asRecord(rec.text_item);
    if (rec.type === 1 && textItem && typeof textItem.text === "string" && textItem.text.trim()) {
      parts.push(textItem.text.trim());
    }
  }
  return parts.join("\n").trim();
}

/**
 * Tencent iLink Bot API HTTP client for personal WeChat (QR login, long-polling getupdates, sendmessage).
 * Protocol contract matches NousResearch/hermes-official-plugins weixin adapter.
 */
export class WeixinIlinkClient {
  private readonly defaultBaseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly pollTimeoutMs: number;

  constructor(options?: WeixinIlinkClientOptions) {
    this.defaultBaseUrl = normalizeBaseUrl(options?.baseUrl);
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.pollTimeoutMs = options?.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  }

  private buildAuthHeaders(botToken: string): Record<string, string> {
    return {
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      Authorization: `Bearer ${botToken}`,
      "X-WECHAT-UIN": randomWechatUinHeader(),
    };
  }

  async getBotQrCode(baseUrl?: string | null): Promise<IlinkQrResponse> {
    const base = normalizeBaseUrl(baseUrl ?? this.defaultBaseUrl);
    const url = `${base}/ilink/bot/get_bot_qrcode?bot_type=3`;
    const res = await this.fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`ilink_qr_fetch_failed: HTTP ${res.status}`);
    }
    const body = asRecord(await res.json());
    const data = asRecord(body?.data) ?? body;
    const qrcode = pickString(data?.qrcode, body?.qrcode);
    const qrUrl = pickString(data?.qrcode_img_content, body?.qrcode_img_content);
    if (!qrcode || !qrUrl) {
      throw new Error("ilink_qr_invalid_response: 缺少 qrcode 或 qrcode_img_content");
    }
    return { qrcode, qrUrl };
  }

  async getQrCodeStatus(qrcode: string, baseUrl?: string | null): Promise<IlinkQrStatusResponse> {
    const base = normalizeBaseUrl(baseUrl ?? this.defaultBaseUrl);
    const url = `${base}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
    const res = await this.fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`ilink_qr_status_failed: HTTP ${res.status}`);
    }
    const body = asRecord(await res.json());
    const data = asRecord(body?.data) ?? body;
    const status = mapQrStatus(pickString(data?.status, body?.status));
    return {
      status,
      botToken: pickString(data?.bot_token, body?.bot_token),
      ilinkBotId: pickString(data?.ilink_bot_id, body?.ilink_bot_id),
      ilinkUserId: pickString(data?.ilink_user_id, body?.ilink_user_id),
      baseUrl: pickString(data?.baseurl, body?.baseurl),
    };
  }

  async getUpdates(params: {
    botToken: string;
    cursor: string;
    botAccountId?: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }): Promise<IlinkGetUpdatesResponse> {
    const base = normalizeBaseUrl(params.baseUrl ?? this.defaultBaseUrl);
    const url = `${base}/ilink/bot/getupdates`;
    const timeoutSignal = AbortSignal.timeout(this.pollTimeoutMs);
    const combinedSignal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: this.buildAuthHeaders(params.botToken),
      body: JSON.stringify({
        get_updates_buf: params.cursor,
        base_info: { channel_version: ILINK_CHANNEL_VERSION },
      }),
      signal: combinedSignal,
    });
    if (!res.ok) {
      throw new Error(`ilink_getupdates_failed: HTTP ${res.status}`);
    }
    const body = asRecord(await res.json());
    const data = asRecord(body?.data) ?? body;
    const nextCursor = pickString(data?.get_updates_buf, body?.get_updates_buf) ?? params.cursor;
    const rawMsgs = Array.isArray(data?.msgs) ? data.msgs : Array.isArray(body?.msgs) ? body.msgs : [];

    const messages: IlinkInboundMessage[] = [];
    for (const raw of rawMsgs) {
      const msg = asRecord(raw);
      if (!msg) continue;
      // message_type === 2 indicates an outbound bot message; skip self-echoes.
      if (msg.message_type === 2) continue;
      const fromUserId = pickString(msg.from_user_id);
      if (!fromUserId) continue;
      if (params.botAccountId && fromUserId === params.botAccountId) continue;
      const text = extractTextFromItems(msg.item_list);
      if (!text) continue;
      const rawId = pickString(
        msg.message_id,
        msg.msg_id,
        typeof msg.seq === "number" || typeof msg.seq === "string" ? String(msg.seq) : null,
      );
      const messageId = rawId ?? `wx_${randomUUID()}`;
      const contextToken = pickString(msg.context_token) ?? "";
      const rawTs = typeof msg.create_time_ms === "number"
        ? msg.create_time_ms
        : typeof msg.create_time === "number"
          ? (msg.create_time < 1e12 ? msg.create_time * 1000 : msg.create_time)
          : Date.now();
      messages.push({
        eventId: params.botAccountId ? `ilink:${params.botAccountId}:${messageId}` : `ilink:${messageId}`,
        messageId,
        fromUserId,
        toUserId: pickString(msg.to_user_id) ?? params.botAccountId ?? "",
        text,
        contextToken,
        timestampMs: rawTs,
      });
    }

    return { messages, nextCursor };
  }

  async sendMessage(params: {
    botToken: string;
    toUserId: string;
    text: string;
    contextToken: string;
    baseUrl?: string | null;
  }): Promise<void> {
    const base = normalizeBaseUrl(params.baseUrl ?? this.defaultBaseUrl);
    const url = `${base}/ilink/bot/sendmessage`;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: this.buildAuthHeaders(params.botToken),
      body: JSON.stringify({
        msg: {
          from_user_id: "",
          to_user_id: params.toUserId,
          client_id: randomUUID(),
          message_type: 2,
          message_state: 2,
          context_token: params.contextToken,
          item_list: [
            {
              type: 1,
              text_item: { text: params.text },
            },
          ],
        },
        base_info: { channel_version: ILINK_CHANNEL_VERSION },
      }),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`ilink_sendmessage_failed: HTTP ${res.status}`);
    }
  }
}
