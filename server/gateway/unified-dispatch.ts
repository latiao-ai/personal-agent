import type { HostTurnResult } from "../coordinator.ts";
import type { Message } from "../store.ts";
import type { BotDispatcher, BotDispatchRequest } from "./engine.ts";

export interface UnifiedGatewayStore {
  bot(id: string): { id: string; threadId?: string } | null | undefined;
  taskByThread(botId: string, threadId: string): { threadId: string } | null | undefined;
  messagesFor(threadId: string): readonly Message[];
}

export type UnifiedStartTurn = (
  botId: string,
  text: string,
  opts: {
    threadId?: string;
    userMessage?: Message;
    onSettled?: (outcome: HostTurnResult) => void;
    onTurnSettled?: () => void;
    onDispatchError?: (message: string) => void;
  },
) => Promise<unknown>;

export interface UnifiedGatewayDispatcherDeps {
  store: UnifiedGatewayStore;
  startTurn: UnifiedStartTurn;
  threadBusy: (botId: string, threadId: string) => boolean;
  fallbackDispatch?: BotDispatcher;
  busyWaitMs?: number;
  busyPollMs?: number;
  turnTimeoutMs?: number;
}

const DEFAULT_BUSY_WAIT_MS = 60_000;
const DEFAULT_BUSY_POLL_MS = 250;
const DEFAULT_TURN_TIMEOUT_MS = 180_000;
const CARD_PENDING_NOTICE = "该操作需要你在 Web 端确认审批或回答问题，请打开前端页面查看。";

function extractReplyAfter(messages: readonly Message[], afterMessageId?: string): string {
  let startIndex = 0;
  if (afterMessageId) {
    const found = messages.findIndex((m) => m.id === afterMessageId);
    if (found >= 0) startIndex = found + 1;
  }
  const parts: string[] = [];
  for (let i = startIndex; i < messages.length; i += 1) {
    const line = messages[i];
    if (line?.role === "bot" && line.kind === "text" && typeof line.text === "string") {
      const trimmed = line.text.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts.join("\n\n");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Dispatches inbound channel messages (WeChat, Feishu, etc.) through the main `startTurn` pipeline
 * so every platform shares the exact same Bot thread, live streaming SSE frames, context, skills, and tools.
 */
export function createUnifiedGatewayDispatcher(deps: UnifiedGatewayDispatcherDeps): BotDispatcher {
  const busyWaitMs = deps.busyWaitMs ?? DEFAULT_BUSY_WAIT_MS;
  const busyPollMs = deps.busyPollMs ?? DEFAULT_BUSY_POLL_MS;
  const turnTimeoutMs = deps.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;

  return async (req: BotDispatchRequest) => {
    const bot = deps.store.bot(req.botId);
    const threadId = req.threadId ?? bot?.threadId;
    if (!bot || !threadId || !deps.store.taskByThread(req.botId, threadId)) {
      if (deps.fallbackDispatch) {
        return deps.fallbackDispatch(req);
      }
      throw new Error(`gateway_bot_not_found: 未找到 Bot ${req.botId} 或对应会话，请重新绑定`);
    }

    const busyDeadline = Date.now() + busyWaitMs;
    while (deps.threadBusy(req.botId, threadId)) {
      if (Date.now() >= busyDeadline) {
        throw new Error("bot_thread_busy: 当前会话正在处理上一条消息，请稍后重试");
      }
      await sleep(busyPollMs);
    }

    const userMessage = req.userMessage as Message | undefined;
    const anchorId = userMessage?.id ?? deps.store.messagesFor(threadId).at(-1)?.id;

    const outcome = await new Promise<HostTurnResult>((resolve, reject) => {
      let finished = false;
      const finishOk = (result: HostTurnResult) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(result);
      };
      const finishErr = (err: Error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(err);
      };
      const timer = setTimeout(() => {
        finishErr(new Error("gateway_turn_timeout: 对话处理超时，请在前端页面查看进度"));
      }, turnTimeoutMs);
      timer.unref?.();

      void deps
        .startTurn(req.botId, req.text, {
          threadId,
          ...(userMessage ? { userMessage } : {}),
          onSettled: (result) => finishOk(result),
          onTurnSettled: () => finishOk({ ok: true, text: "" }),
          onDispatchError: (message) => finishErr(new Error(message)),
        })
        .catch((err: unknown) => {
          finishErr(err instanceof Error ? err : new Error(String(err)));
        });
    });

    if (!outcome.ok) {
      throw new Error(outcome.failure?.text || outcome.text || "对话处理失败");
    }

    const persistedReply = extractReplyAfter(deps.store.messagesFor(threadId), anchorId);
    const replyText =
      persistedReply ||
      outcome.text?.trim() ||
      (outcome.cards || outcome.approvalAsk ? CARD_PENDING_NOTICE : null);

    return { replyText, handledThreadSync: true };
  };
}
