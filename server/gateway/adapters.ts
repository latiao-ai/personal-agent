import { randomBytes, randomUUID } from "node:crypto";

import type {
  GatewayAdapterState,
  GatewayAdapterStatus,
  GatewayPlatformName,
  NormalizedInboundMessage,
  WeixinIlinkQrSession,
} from "../../shared/gateway.ts";
import type { ChannelBinding } from "../../shared/portal.ts";
import {
  createFeishuWsConnection,
  type FeishuConnectionFactory,
  type FeishuLiveConnection,
} from "./feishu-ws.ts";
import { WeixinIlinkClient } from "./weixin-ilink.ts";

export type InboundMessageHandler = (message: NormalizedInboundMessage) => Promise<void> | void;

export type SecretResolver = (
  tenantId: string,
  platform: "feishu" | "weixin",
  platformAppId: string,
) => string | null;

export type AdapterLogger = (level: "info" | "warn" | "error", eventType: string, message: string) => void;

export interface ChannelAdapter {
  readonly platform: GatewayPlatformName;
  start(): Promise<void>;
  stop(): Promise<void>;
  reload(bindings: ChannelBinding[]): void;
  sendReply(target: { chatId: string; replyToMessageId: string; appId: string; text: string }): Promise<void>;
  getStatus(): GatewayAdapterStatus;
  onMessage(handler: InboundMessageHandler): () => void;
}

export interface AdapterReplyRecord {
  platform: "feishu" | "weixin";
  appId: string;
  chatId: string;
  replyToMessageId: string;
  text: string;
  at: number;
}

export type ReplySender = (record: AdapterReplyRecord) => Promise<void> | void;

interface ActiveFeishuConn {
  secret: string;
  conn: FeishuLiveConnection;
}

/**
 * Feishu long-connection (WebSocket) adapter following Hermes gateway layering.
 * Permissions required: im:message, im.message.receive_v1, im:message:send_as_bot,
 * im:message:send (card callbacks), im:resource, im:chat, card.action.trigger.
 */
export class FeishuAdapter implements ChannelAdapter {
  readonly platform = "feishu" as const;
  private state: GatewayAdapterState = "offline";
  private activeBindings: ChannelBinding[] = [];
  private lastEventAt: number | null = null;
  private lastError: string | null = null;
  private readonly listeners = new Set<InboundMessageHandler>();
  private readonly replySender?: ReplySender;
  readonly sentReplies: AdapterReplyRecord[] = [];
  private reconnectDelayMs = 2_000;
  private readonly now: () => number;
  private readonly liveTransport: boolean;
  private readonly resolveSecret?: SecretResolver;
  private readonly connectionFactory: FeishuConnectionFactory;
  private readonly onLog?: AdapterLogger;
  private readonly liveConnections = new Map<string, ActiveFeishuConn>();

  constructor(options?: {
    replySender?: ReplySender;
    now?: () => number;
    liveTransport?: boolean;
    resolveSecret?: SecretResolver;
    connectionFactory?: FeishuConnectionFactory;
    onLog?: AdapterLogger;
  }) {
    this.replySender = options?.replySender;
    this.now = options?.now ?? Date.now;
    this.liveTransport = options?.liveTransport ?? false;
    this.resolveSecret = options?.resolveSecret;
    this.connectionFactory = options?.connectionFactory ?? createFeishuWsConnection;
    this.onLog = options?.onLog;
  }

  async start(): Promise<void> {
    this.state = "online";
    this.lastError = null;
    this.reconnectDelayMs = 2_000;
    if (this.liveTransport) {
      await this.syncLiveConnections();
    }
  }

  async stop(): Promise<void> {
    this.state = "offline";
    const entries = Array.from(this.liveConnections.values());
    this.liveConnections.clear();
    await Promise.allSettled(entries.map((entry) => entry.conn.stop()));
  }

  reload(bindings: ChannelBinding[]): void {
    this.activeBindings = bindings.filter((b) => b.platform === "feishu" && b.status === "active");
    if (this.liveTransport && this.state !== "offline") {
      void this.syncLiveConnections();
    }
  }

  private async syncLiveConnections(): Promise<void> {
    const desired = new Map<string, string>();
    for (const binding of this.activeBindings) {
      if (desired.has(binding.platformAppId)) continue;
      const secret = this.resolveSecret?.(binding.tenantId, "feishu", binding.platformAppId);
      if (secret) {
        desired.set(binding.platformAppId, secret);
      }
    }

    for (const [appId, entry] of this.liveConnections.entries()) {
      const nextSecret = desired.get(appId);
      if (!nextSecret || nextSecret !== entry.secret) {
        this.liveConnections.delete(appId);
        await entry.conn.stop().catch(() => {});
      }
    }

    for (const [appId, secret] of desired.entries()) {
      if (this.liveConnections.has(appId)) continue;
      const conn = this.connectionFactory(
        { appId, appSecret: secret },
        async (message) => {
          await this.ingestEvent(message);
        },
        (err) => {
          this.lastError = err.message;
          this.onLog?.("error", "feishu_ws_error", `飞书应用 ${appId} 长连接异常：${err.message}`);
        },
      );
      this.liveConnections.set(appId, { secret, conn });
      try {
        await conn.start();
        this.lastError = null;
        this.onLog?.("info", "feishu_ws_connected", `飞书应用 ${appId} WebSocket 长连接已建立`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = msg;
        this.liveConnections.delete(appId);
        this.onLog?.("error", "feishu_ws_connect_failed", `飞书应用 ${appId} 长连接启动失败：${msg}`);
      }
    }
  }

  /** Simulates or handles a WebSocket disconnect and exponential backoff reconnect (2s->5s->10s->30s->60s). */
  markReconnecting(reason: string): number {
    this.state = "reconnecting";
    this.lastError = reason;
    const delay = this.reconnectDelayMs;
    const ladder = [2_000, 5_000, 10_000, 30_000, 60_000];
    const nextIdx = Math.min(ladder.indexOf(delay) + 1, ladder.length - 1);
    this.reconnectDelayMs = ladder[nextIdx] ?? 60_000;
    return delay;
  }

  markReconnected(): void {
    this.state = "online";
    this.lastError = null;
    this.reconnectDelayMs = 2_000;
  }

  async ingestEvent(message: Omit<NormalizedInboundMessage, "platform">): Promise<void> {
    this.lastEventAt = this.now();
    const normalized: NormalizedInboundMessage = { ...message, platform: "feishu" };
    for (const listener of this.listeners) {
      await listener(normalized);
    }
  }

  async sendReply(target: { chatId: string; replyToMessageId: string; appId: string; text: string }): Promise<void> {
    const record: AdapterReplyRecord = {
      platform: "feishu",
      appId: target.appId,
      chatId: target.chatId,
      replyToMessageId: target.replyToMessageId,
      text: target.text,
      at: this.now(),
    };
    this.sentReplies.push(record);
    if (this.replySender) {
      await this.replySender(record);
      return;
    }
    const activeConn = this.liveConnections.get(target.appId);
    if (activeConn) {
      await activeConn.conn.sendReply({
        chatId: target.chatId,
        replyToMessageId: target.replyToMessageId,
        text: target.text,
      });
    }
  }

  getStatus(): GatewayAdapterStatus {
    return {
      platform: "feishu",
      state: this.state,
      activeBindings: this.activeBindings.length,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
      note:
        this.liveConnections.size > 0
          ? `WebSocket 长连接已建立（${this.liveConnections.size} 个应用在线）`
          : "WebSocket 长连接模式（支持私聊与内部群 @ 回复）",
    };
  }

  onMessage(handler: InboundMessageHandler): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

const ILINK_QR_TTL_MS = 5 * 60_000;

interface InternalWeixinQrSession {
  publicSession: WeixinIlinkQrSession;
  remoteQrCode: string | null;
  botToken: string | null;
  baseUrl: string | null;
  autoBound: boolean;
}

interface ActiveWeixinPoller {
  token: string;
  tenantId: string;
  baseUrl: string | null;
  abort: AbortController;
  done: Promise<void>;
}

/**
 * Personal WeChat (Weixin) adapter via Tencent iLink Bot API (long-polling + QR bind).
 * Generates an iLink bot identity (xxx@im.bot); DM-first (ordinary WeChat groups are not promised).
 */
export class WeixinAdapter implements ChannelAdapter {
  readonly platform = "weixin" as const;
  private state: GatewayAdapterState = "offline";
  private activeBindings: ChannelBinding[] = [];
  private lastEventAt: number | null = null;
  private lastError: string | null = null;
  private readonly listeners = new Set<InboundMessageHandler>();
  private readonly replySender?: ReplySender;
  readonly sentReplies: AdapterReplyRecord[] = [];
  private readonly qrSessions = new Map<string, InternalWeixinQrSession>();
  private readonly now: () => number;
  private readonly liveTransport: boolean;
  private readonly ilinkClient: WeixinIlinkClient;
  private readonly resolveSecret?: SecretResolver;
  private readonly onLog?: AdapterLogger;
  private readonly pollers = new Map<string, ActiveWeixinPoller>();
  private readonly contextTokens = new Map<string, string>();
  private readonly baseUrlsByAppId = new Map<string, string>();

  static readonly GROUP_LIMITATION_NOTE = "个人微信以私聊为主（iLink 机器人一般不能进普通微信群，不承诺群聊回复）";

  constructor(options?: {
    replySender?: ReplySender;
    now?: () => number;
    liveTransport?: boolean;
    ilinkClient?: WeixinIlinkClient;
    resolveSecret?: SecretResolver;
    onLog?: AdapterLogger;
  }) {
    this.replySender = options?.replySender;
    this.now = options?.now ?? Date.now;
    this.liveTransport = options?.liveTransport ?? false;
    this.ilinkClient = options?.ilinkClient ?? new WeixinIlinkClient();
    this.resolveSecret = options?.resolveSecret;
    this.onLog = options?.onLog;
  }

  async start(): Promise<void> {
    this.state = "online";
    this.lastError = null;
    if (this.liveTransport) {
      this.syncLivePollers();
    }
  }

  async stop(): Promise<void> {
    this.state = "offline";
    const active = Array.from(this.pollers.values());
    this.pollers.clear();
    for (const poller of active) {
      poller.abort.abort();
    }
    await Promise.allSettled(active.map((p) => p.done));
  }

  reload(bindings: ChannelBinding[]): void {
    this.activeBindings = bindings.filter((b) => b.platform === "weixin" && b.status === "active");
    if (this.liveTransport && this.state !== "offline") {
      this.syncLivePollers();
    }
  }

  private syncLivePollers(): void {
    const desired = new Map<string, { tenantId: string; token: string }>();
    for (const binding of this.activeBindings) {
      if (desired.has(binding.platformAppId)) continue;
      const token = this.resolveSecret?.(binding.tenantId, "weixin", binding.platformAppId);
      if (token) {
        desired.set(binding.platformAppId, { tenantId: binding.tenantId, token });
      }
    }

    for (const [appId, poller] of this.pollers.entries()) {
      const next = desired.get(appId);
      if (!next || next.token !== poller.token) {
        poller.abort.abort();
        this.pollers.delete(appId);
      }
    }

    for (const [appId, entry] of desired.entries()) {
      if (this.pollers.has(appId)) continue;
      const abort = new AbortController();
      const baseUrl = this.baseUrlsByAppId.get(appId) ?? null;
      const done = this.runPollerLoop(appId, entry.token, baseUrl, abort.signal);
      this.pollers.set(appId, {
        token: entry.token,
        tenantId: entry.tenantId,
        baseUrl,
        abort,
        done,
      });
    }
  }

  private async runPollerLoop(
    appId: string,
    token: string,
    baseUrl: string | null,
    signal: AbortSignal,
  ): Promise<void> {
    let cursor = "";
    let backoffMs = 2_000;
    this.onLog?.("info", "weixin_poller_started", `个人微信 iLink 长轮询已启动（${appId}）`);

    while (!signal.aborted && this.state !== "offline") {
      try {
        const res = await this.ilinkClient.getUpdates({
          botToken: token,
          cursor,
          botAccountId: appId,
          baseUrl,
          signal,
        });
        cursor = res.nextCursor;
        backoffMs = 2_000;
        this.lastError = null;

        for (const msg of res.messages) {
          if (msg.contextToken) {
            this.contextTokens.set(`${appId}:${msg.fromUserId}`, msg.contextToken);
          }
          await this.ingestEvent({
            eventId: msg.eventId,
            messageId: msg.messageId,
            appId,
            chatId: msg.fromUserId,
            chatType: "p2p",
            senderId: msg.fromUserId,
            text: msg.text,
            mentionedBot: true,
            rawTimestampMs: msg.timestampMs,
          });
        }
      } catch (err) {
        if (signal.aborted) break;
        const msg = err instanceof Error ? err.message : String(err);
        // Normal long-poll timeout should immediately resume without noisy errors.
        if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
          continue;
        }
        this.lastError = msg;
        this.onLog?.("warn", "weixin_poller_error", `个人微信 iLink 轮询异常（${appId}）：${msg}，${backoffMs / 1000}s 后重试`);
        await sleepWithSignal(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
  }

  startIlinkQrLogin(options?: { botId?: string }): WeixinIlinkQrSession {
    const now = this.now();
    const sessionId = `ilink_qr_${randomBytes(12).toString("hex")}`;
    const publicSession: WeixinIlinkQrSession = {
      sessionId,
      qrUrl: `https://ilink.weixin.qq.com/bot/qr?session=${encodeURIComponent(sessionId)}`,
      status: "pending",
      ilinkAccountId: null,
      ilinkUserId: null,
      botId: options?.botId?.trim() || null,
      autoBound: false,
      createdAt: now,
      expiresAt: now + ILINK_QR_TTL_MS,
      groupSupportNote: WeixinAdapter.GROUP_LIMITATION_NOTE,
    };
    this.qrSessions.set(sessionId, {
      publicSession,
      remoteQrCode: null,
      botToken: null,
      baseUrl: null,
      autoBound: false,
    });
    return { ...publicSession };
  }

  /** Requests a real Tencent iLink QR code when live transport is enabled; falls back to local session in unit tests. */
  async startIlinkQrLoginLive(options?: { botId?: string }): Promise<WeixinIlinkQrSession> {
    if (!this.liveTransport) {
      return this.startIlinkQrLogin(options);
    }
    const remote = await this.ilinkClient.getBotQrCode();
    const now = this.now();
    const sessionId = `ilink_qr_${randomBytes(12).toString("hex")}`;
    const publicSession: WeixinIlinkQrSession = {
      sessionId,
      qrUrl: remote.qrUrl,
      status: "pending",
      ilinkAccountId: null,
      ilinkUserId: null,
      botId: options?.botId?.trim() || null,
      autoBound: false,
      createdAt: now,
      expiresAt: now + ILINK_QR_TTL_MS,
      groupSupportNote: WeixinAdapter.GROUP_LIMITATION_NOTE,
    };
    this.qrSessions.set(sessionId, {
      publicSession,
      remoteQrCode: remote.qrcode,
      botToken: null,
      baseUrl: null,
      autoBound: false,
    });
    return { ...publicSession };
  }

  /** Polls Tencent iLink for QR scan confirmation and returns the public session plus any newly confirmed credentials. */
  async pollIlinkQrStatus(sessionId: string): Promise<{
    session: WeixinIlinkQrSession;
    botToken: string | null;
    baseUrl: string | null;
    needsAutoBind: boolean;
  } | null> {
    const entry = this.qrSessions.get(sessionId);
    if (!entry) return null;
    if (
      (entry.publicSession.status === "pending" || entry.publicSession.status === "scanned") &&
      this.now() > entry.publicSession.expiresAt
    ) {
      entry.publicSession.status = "expired";
      return { session: { ...entry.publicSession }, botToken: null, baseUrl: null, needsAutoBind: false };
    }

    if (
      entry.remoteQrCode &&
      (entry.publicSession.status === "pending" || entry.publicSession.status === "scanned")
    ) {
      const remoteStatus = await this.ilinkClient.getQrCodeStatus(entry.remoteQrCode);
      entry.publicSession.status = remoteStatus.status;
      if (remoteStatus.status === "confirmed") {
        const accountId = remoteStatus.ilinkBotId || `bot_${randomUUID().slice(0, 8)}@im.bot`;
        entry.publicSession.ilinkAccountId = accountId;
        entry.publicSession.ilinkUserId = remoteStatus.ilinkUserId;
        entry.botToken = remoteStatus.botToken;
        entry.baseUrl = remoteStatus.baseUrl;
        if (remoteStatus.baseUrl) {
          this.baseUrlsByAppId.set(accountId, remoteStatus.baseUrl);
        }
      }
    }

    const needsAutoBind =
      entry.publicSession.status === "confirmed" &&
      !entry.autoBound &&
      Boolean(entry.publicSession.botId && entry.publicSession.ilinkAccountId);

    return {
      session: { ...entry.publicSession },
      botToken: entry.botToken,
      baseUrl: entry.baseUrl,
      needsAutoBind,
    };
  }

  markIlinkQrAutoBound(sessionId: string): void {
    const entry = this.qrSessions.get(sessionId);
    if (!entry) return;
    entry.autoBound = true;
    entry.publicSession.autoBound = true;
  }

  confirmIlinkQrLogin(sessionId: string, ilinkAccountId?: string): WeixinIlinkQrSession | null {
    const existing = this.qrSessions.get(sessionId);
    if (!existing) return null;
    if (this.now() > existing.publicSession.expiresAt) {
      existing.publicSession.status = "expired";
      return { ...existing.publicSession };
    }
    const accountId = ilinkAccountId?.trim() || `bot_${randomUUID().slice(0, 8)}@im.bot`;
    existing.publicSession.status = "confirmed";
    existing.publicSession.ilinkAccountId = accountId;
    return { ...existing.publicSession };
  }

  getIlinkQrSession(sessionId: string): WeixinIlinkQrSession | null {
    const existing = this.qrSessions.get(sessionId);
    if (!existing) return null;
    if (existing.publicSession.status === "pending" && this.now() > existing.publicSession.expiresAt) {
      existing.publicSession.status = "expired";
    }
    return { ...existing.publicSession };
  }

  async ingestEvent(message: Omit<NormalizedInboundMessage, "platform">): Promise<void> {
    this.lastEventAt = this.now();
    const normalized: NormalizedInboundMessage = { ...message, platform: "weixin" };
    for (const listener of this.listeners) {
      await listener(normalized);
    }
  }

  async sendReply(target: { chatId: string; replyToMessageId: string; appId: string; text: string }): Promise<void> {
    const record: AdapterReplyRecord = {
      platform: "weixin",
      appId: target.appId,
      chatId: target.chatId,
      replyToMessageId: target.replyToMessageId,
      text: target.text,
      at: this.now(),
    };
    this.sentReplies.push(record);
    if (this.replySender) {
      await this.replySender(record);
      return;
    }
    if (!this.liveTransport) return;

    const poller = this.pollers.get(target.appId);
    const binding = this.activeBindings.find((b) => b.platformAppId === target.appId);
    const token =
      poller?.token ?? (binding ? this.resolveSecret?.(binding.tenantId, "weixin", target.appId) : null);
    if (!token) {
      throw new Error(`weixin_token_missing: 未找到微信机器人 ${target.appId} 的 iLink 令牌`);
    }
    const contextToken = this.contextTokens.get(`${target.appId}:${target.chatId}`) ?? "";
    await this.ilinkClient.sendMessage({
      botToken: token,
      toUserId: target.chatId,
      text: target.text,
      contextToken,
      baseUrl: poller?.baseUrl ?? this.baseUrlsByAppId.get(target.appId) ?? null,
    });
  }

  getStatus(): GatewayAdapterStatus {
    return {
      platform: "weixin",
      state: this.state,
      activeBindings: this.activeBindings.length,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
      note:
        this.pollers.size > 0
          ? `iLink 长轮询在线（${this.pollers.size} 个微信账号）· ${WeixinAdapter.GROUP_LIMITATION_NOTE}`
          : WeixinAdapter.GROUP_LIMITATION_NOTE,
    };
  }

  onMessage(handler: InboundMessageHandler): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Enterprise WeChat (WeCom) placeholder adapter — explicitly out of scope for add-unified-login.
 * Does not connect to wss://openws.work.weixin.qq.com.
 */
export class WeComAdapter implements ChannelAdapter {
  readonly platform = "wecom" as const;

  async start(): Promise<void> {
    // Intentionally a no-op placeholder.
  }

  async stop(): Promise<void> {
    // Intentionally a no-op placeholder.
  }

  reload(_bindings: ChannelBinding[]): void {
    // Intentionally a no-op placeholder.
  }

  async sendReply(): Promise<void> {
    throw new Error("wecom_not_implemented: 企业微信（WeCom）适配器本次为占位，暂未接通");
  }

  getStatus(): GatewayAdapterStatus {
    return {
      platform: "wecom",
      state: "placeholder",
      activeBindings: 0,
      lastEventAt: null,
      lastError: null,
      note: "企业微信（WeCom）本次仅留占位接口，未接通",
    };
  }

  onMessage(): () => void {
    return () => {};
  }
}
