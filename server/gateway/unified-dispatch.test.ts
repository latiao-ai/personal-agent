import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApprovalEngine } from "../approvals/engine.ts";
import { IsolationEngine } from "../isolation/engine.ts";
import { MemorySkillEngine } from "../memory-skill/engine.ts";
import { PatrolEngine } from "../patrol/engine.ts";
import { PortalEngine } from "../portal/engine.ts";
import type { Message } from "../store.ts";
import { TicketEngine } from "../tickets/engine.ts";
import { ChannelGatewayEngine } from "./engine.ts";
import { createStoreThreadSink, type StoreLikeForGateway } from "./thread-sync.ts";
import { createUnifiedGatewayDispatcher, type UnifiedGatewayStore } from "./unified-dispatch.ts";

interface FakeBot {
  id: string;
  name: string;
  soul?: string;
  defaultBot?: boolean;
  threadId: string;
}

class InMemoryGatewayStore implements StoreLikeForGateway, UnifiedGatewayStore {
  readonly bots: FakeBot[] = [];
  private readonly threads = new Map<string, Message[]>();
  private readonly tasksByBot = new Map<string, Set<string>>();
  private seq = 0;

  createBot(input: { id: string; name: string; soul?: string; defaultBot?: boolean }): FakeBot {
    const threadId = `thread_${input.id}`;
    const bot: FakeBot = { ...input, threadId };
    this.bots.push(bot);
    this.threads.set(threadId, []);
    this.tasksByBot.set(input.id, new Set([threadId]));
    return bot;
  }

  bot(id: string): FakeBot | undefined {
    return this.bots.find((b) => b.id === id);
  }

  taskByThread(botId: string, threadId: string): { threadId: string } | undefined {
    return this.tasksByBot.get(botId)?.has(threadId) ? { threadId } : undefined;
  }

  createTask(botId: string): { threadId: string } | undefined {
    if (!this.bot(botId)) return undefined;
    const threadId = `thread_${botId}_${++this.seq}`;
    this.threads.set(threadId, []);
    const set = this.tasksByBot.get(botId) ?? new Set<string>();
    set.add(threadId);
    this.tasksByBot.set(botId, set);
    return { threadId };
  }

  messagesFor(threadId: string): readonly Message[] {
    return this.threads.get(threadId) ?? [];
  }

  messagesTail(threadId: string, limit: number): { messages: Message[] } {
    const all = this.threads.get(threadId) ?? [];
    return { messages: all.slice(-limit) };
  }

  appendMessage(
    threadId: string,
    message:
      | { role: "user"; kind: "text"; text: string; source: "feishu" | "weixin"; at?: number }
      | { role: "bot"; kind: "text"; text: string; at?: number }
      | { role: "bot"; kind: "activity"; tool: { name: string; ok: boolean }; at?: number },
  ): Message {
    const full = { id: `msg_${++this.seq}`, at: message.at ?? Date.now(), ...message } as Message;
    const list = this.threads.get(threadId) ?? [];
    list.push(full);
    this.threads.set(threadId, list);
    return full;
  }

  patchTask(): void {
    // Recorded as no-op for unit test.
  }
}

describe("Unified Hermes-style gateway dispatch via startTurn", () => {
  let tmpDir: string;
  let store: InMemoryGatewayStore;
  let portal: PortalEngine;
  let isolation: IsolationEngine;
  let tickets: TicketEngine;
  let approvals: ApprovalEngine;
  let patrol: PatrolEngine;
  let memorySkill: MemorySkillEngine;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omb-unified-gw-"));
    store = new InMemoryGatewayStore();
    tickets = new TicketEngine({ dbPath: join(tmpDir, "tickets.sqlite") });
    approvals = new ApprovalEngine({ dbPath: join(tmpDir, "approvals.sqlite") });
    patrol = new PatrolEngine({ dbPath: join(tmpDir, "patrol.sqlite"), tickets, approvals });
    memorySkill = new MemorySkillEngine({ dbPath: join(tmpDir, "memory.sqlite") });
    isolation = new IsolationEngine({
      dbPath: join(tmpDir, "isolation.sqlite"),
      dataDir: tmpDir,
      memorySkill,
      vault: approvals.vault,
    });
    portal = new PortalEngine({
      dbPath: join(tmpDir, "portal.sqlite"),
      tickets,
      approvals,
      patrol,
      memorySkill,
      isolation,
      bootstrapAdmin: { username: "admin", password: "AdminPassword#1" },
    });
  });

  afterEach(() => {
    portal.close();
    isolation.close();
    memorySkill.close();
    patrol.close();
    approvals.close();
    tickets.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("routes WeChat DM through startTurn on the shared Web UI thread with no duplicate messages", async () => {
    const bot = store.createBot({ id: "bot_expr", name: "表达练习专家", soul: "你是表达练习专家" });
    const admin = portal.loginAdmin("admin", "AdminPassword#1").session;
    const session = portal.createPortalUserAsAdmin(admin, {
      username: "alice",
      password: "UserPass#123",
      role: "customer",
      tenantId: "tenant_a",
      autoSwitchSession: true,
    }).customerSession!.session;
    isolation.registerBot({ tenantId: "tenant_a", botId: bot.id, role: "lead" });

    portal.bindWeixinIdentity(session, { weixinOpenId: "wx_user_1", ilinkAccountId: "ilink_bot_1" });
    portal.createChannelBinding(session, {
      botId: bot.id,
      platform: "weixin",
      platformAppId: "ilink_bot_1",
      chatId: "*",
      chatType: "p2p",
    });

    const startTurnSpy = vi.fn(async (botId: string, text: string, opts: {
      threadId?: string;
      userMessage?: Message;
      onSettled?: (outcome: { ok: boolean; text: string }) => void;
    }) => {
      expect(botId).toBe(bot.id);
      expect(opts.threadId).toBe(bot.threadId);
      expect(opts.userMessage?.text).toBe(text);
      const reply = `收到「${text}」，我是表达练习专家。`;
      store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: reply });
      opts.onSettled?.({ ok: true, text: reply });
      return opts.userMessage;
    });

    const gateway = new ChannelGatewayEngine({
      dataDir: tmpDir,
      portal,
      threadSink: createStoreThreadSink(store, {
        listTenantBotIds: (tenantId) => isolation.store.listBotProfiles(tenantId).map((b) => b.botId),
      }),
      dispatchToBot: createUnifiedGatewayDispatcher({
        store,
        startTurn: startTurnSpy,
        threadBusy: () => false,
      }),
    });

    const outcome = await gateway.handleInbound({
      platform: "weixin",
      appId: "ilink_bot_1",
      eventId: "evt_wx_1",
      messageId: "msg_wx_1",
      chatId: "wx_user_1",
      chatType: "p2p",
      senderId: "wx_user_1",
      text: "你好呀",
      mentionedBot: true,
    });

    expect(outcome.status).toBe("routed");
    expect(outcome.threadId).toBe(bot.threadId);
    expect(outcome.replyText).toBe("收到「你好呀」，我是表达练习专家。");
    expect(startTurnSpy).toHaveBeenCalledTimes(1);

    const messages = store.messagesFor(bot.threadId);
    expect(messages.filter((m) => m.role === "user").map((m) => ({ text: m.text, source: m.source }))).toEqual([
      { text: "你好呀", source: "weixin" },
    ]);
    expect(messages.filter((m) => m.role === "bot" && m.kind === "text").map((m) => m.text)).toEqual([
      "收到「你好呀」，我是表达练习专家。",
    ]);
    expect(gateway.weixin.sentReplies.map((r) => r.text)).toEqual(["收到「你好呀」，我是表达练习专家。"]);

    gateway.close();
  });

  it("maps legacy default-bot bindings to the tenant's real store bot and waits when thread is busy", async () => {
    const bot = store.createBot({ id: "bot_clover", name: "Clover", defaultBot: true });
    const admin = portal.loginAdmin("admin", "AdminPassword#1").session;
    const session = portal.createPortalUserAsAdmin(admin, {
      username: "bob",
      password: "UserPass#123",
      role: "customer",
      tenantId: "tenant_b",
      autoSwitchSession: true,
    }).customerSession!.session;
    isolation.registerBot({ tenantId: "tenant_b", botId: bot.id, role: "lead" });

    portal.bindWeixinIdentity(session, { weixinOpenId: "wx_bob", ilinkAccountId: "ilink_bot_2" });
    portal.createChannelBinding(session, {
      botId: "default-bot",
      platform: "weixin",
      platformAppId: "ilink_bot_2",
      chatId: "*",
      chatType: "p2p",
    });

    let busyChecks = 0;
    const gateway = new ChannelGatewayEngine({
      dataDir: tmpDir,
      portal,
      threadSink: createStoreThreadSink(store, {
        listTenantBotIds: (tenantId) => isolation.store.listBotProfiles(tenantId).map((b) => b.botId),
      }),
      dispatchToBot: createUnifiedGatewayDispatcher({
        store,
        busyPollMs: 5,
        busyWaitMs: 500,
        threadBusy: () => {
          busyChecks += 1;
          return busyChecks <= 2;
        },
        startTurn: async (botId, _text, opts) => {
          expect(botId).toBe(bot.id);
          store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "Clover 回复" });
          opts.onSettled?.({ ok: true, text: "Clover 回复" });
        },
      }),
    });

    const outcome = await gateway.handleInbound({
      platform: "weixin",
      appId: "ilink_bot_2",
      eventId: "evt_wx_2",
      messageId: "msg_wx_2",
      chatId: "wx_bob",
      chatType: "p2p",
      senderId: "wx_bob",
      text: "在吗",
      mentionedBot: true,
    });

    expect(outcome.status).toBe("routed");
    expect(outcome.botId).toBe(bot.id);
    expect(outcome.threadId).toBe(bot.threadId);
    expect(busyChecks).toBeGreaterThanOrEqual(3);
    expect(store.messagesFor(bot.threadId).map((m) => m.text)).toEqual(["在吗", "Clover 回复"]);

    gateway.close();
  });
});
