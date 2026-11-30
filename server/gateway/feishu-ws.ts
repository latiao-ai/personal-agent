import * as lark from "@larksuiteoapi/node-sdk";

import type { NormalizedInboundMessage } from "../../shared/gateway.ts";

export interface FeishuAppCredentials {
  appId: string;
  appSecret: string;
}

export interface FeishuLiveConnection {
  readonly appId: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  sendReply(target: { chatId: string; replyToMessageId: string; text: string }): Promise<void>;
}

export type FeishuConnectionFactory = (
  creds: FeishuAppCredentials,
  onMessage: (message: Omit<NormalizedInboundMessage, "platform">) => Promise<void>,
  onError?: (err: Error) => void,
) => FeishuLiveConnection;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function pickString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** Parses a Feishu `im.message.receive_v1` event payload into NormalizedInboundMessage fields. */
export function parseFeishuReceiveEvent(
  appId: string,
  rawData: unknown,
): Omit<NormalizedInboundMessage, "platform"> | null {
  const root = asRecord(rawData);
  if (!root) return null;
  const header = asRecord(root.header);
  const event = asRecord(root.event) ?? root;
  const message = asRecord(event.message);
  const sender = asRecord(event.sender);
  if (!message || !sender) return null;

  // Ignore bot / app self-messages to avoid echo loops.
  if (sender.sender_type && sender.sender_type !== "user") return null;
  if (message.message_type !== "text") return null;

  const senderIdObj = asRecord(sender.sender_id);
  const senderId = pickString(senderIdObj?.open_id, senderIdObj?.user_id, senderIdObj?.union_id);
  const chatId = pickString(message.chat_id);
  const messageId = pickString(message.message_id);
  if (!senderId || !chatId || !messageId) return null;

  let text = "";
  const rawContent = pickString(message.content);
  if (rawContent) {
    try {
      const parsed = asRecord(JSON.parse(rawContent));
      text = pickString(parsed?.text) ?? "";
    } catch {
      return null;
    }
  }
  if (!text) return null;

  const chatType = message.chat_type === "group" ? "group" : "p2p";
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  const mentionedBot = chatType === "p2p" ? true : mentions.length > 0 || /@_user_\d+/.test(text);
  const cleanedText = chatType === "group" ? text.replace(/@_user_\d+\s*/g, "").trim() || text : text;

  const eventId = pickString(root.event_id, header?.event_id, messageId) ?? messageId;
  const createTimeStr = pickString(message.create_time);
  const rawTimestampMs = createTimeStr && /^\d+$/.test(createTimeStr) ? Number(createTimeStr) : undefined;

  return {
    eventId,
    messageId,
    appId,
    chatId,
    chatType,
    senderId,
    text: cleanedText,
    mentionedBot,
    ...(rawTimestampMs !== undefined ? { rawTimestampMs } : {}),
  };
}

/**
 * Default Feishu WebSocket long-connection factory powered by `@larksuiteoapi/node-sdk`.
 * Requires `im:message`, `im.message.receive_v1`, and `im:message:send_as_bot` permissions.
 */
export const createFeishuWsConnection: FeishuConnectionFactory = (creds, onMessage, onError) => {
  const client = new lark.Client({
    appId: creds.appId,
    appSecret: creds.appSecret,
    domain: lark.Domain.Feishu,
    loggerLevel: lark.LoggerLevel.warn,
  });

  let wsClient: lark.WSClient | null = null;

  return {
    appId: creds.appId,

    async start(): Promise<void> {
      if (wsClient) return;
      const dispatcher = new lark.EventDispatcher({}).register({
        "im.message.receive_v1": async (data: unknown) => {
          try {
            const parsed = parseFeishuReceiveEvent(creds.appId, data);
            if (parsed) {
              await onMessage(parsed);
            }
          } catch (err) {
            onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        },
      });
      wsClient = new lark.WSClient({
        appId: creds.appId,
        appSecret: creds.appSecret,
        domain: lark.Domain.Feishu,
        loggerLevel: lark.LoggerLevel.warn,
      });
      await wsClient.start({ eventDispatcher: dispatcher });
    },

    async stop(): Promise<void> {
      if (!wsClient) return;
      const current = wsClient;
      wsClient = null;
      const closable = current as unknown as { close?: (opts?: { force?: boolean }) => void };
      closable.close?.({ force: true });
    },

    async sendReply(target: { chatId: string; replyToMessageId: string; text: string }): Promise<void> {
      const content = JSON.stringify({ text: target.text });
      if (target.replyToMessageId) {
        await client.im.v1.message.reply({
          path: { message_id: target.replyToMessageId },
          data: { msg_type: "text", content },
        });
        return;
      }
      await client.im.v1.message.create({
        params: { receive_id_type: "chat_id" },
        data: {
          receive_id: target.chatId,
          msg_type: "text",
          content,
        },
      });
    },
  };
};
