import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalHost } from "../approvals/host.ts";
import { createIsolationHost } from "../isolation/host.ts";
import { createMemorySkillHost } from "../memory-skill/host.ts";
import { createPatrolHost } from "../patrol/host.ts";
import { PortalEngine } from "../portal/engine.ts";
import { createPortalRoutes } from "../routes/portal.ts";
import { createTicketHost } from "../tickets/host.ts";
import { ChannelGatewayEngine } from "./engine.ts";
import {
  parseFeishuReceiveEvent,
  type FeishuAppCredentials,
  type FeishuConnectionFactory,
} from "./feishu-ws.ts";
import { WeixinIlinkClient } from "./weixin-ilink.ts";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("live gateway transports: Weixin iLink QR + long-polling and Feishu WS", () => {
  let tmpDir: string;
  let portal: PortalEngine;
  let cleanupFns: Array<() => void>;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omb-gw-live-"));
    const tickets = createTicketHost(tmpDir);
    const approvals = createApprovalHost(tmpDir);
    const patrol = createPatrolHost(tmpDir, { tickets: tickets.engine, approvals: approvals.engine });
    const memorySkill = createMemorySkillHost(tmpDir);
    const isolation = createIsolationHost(tmpDir, { memorySkill: memorySkill.engine, vault: approvals.engine.vault });
    portal = new PortalEngine({
      dbPath: join(tmpDir, "portal.sqlite"),
      tickets: tickets.engine,
      approvals: approvals.engine,
      patrol: patrol.engine,
      memorySkill: memorySkill.engine,
      isolation: isolation.engine,
      bootstrapAdmin: { username: "admin", password: "AdminPassword#1" },
    });
    cleanupFns = [
      () => portal.close(),
      () => isolation.close(),
      () => memorySkill.close(),
      () => patrol.close(),
      () => approvals.close(),
      () => tickets.close(),
    ];
  });

  afterEach(() => {
    for (const fn of cleanupFns) fn();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function setupCustomer(username: string, tenantId: string) {
    const admin = portal.loginAdmin("admin", "AdminPassword#1").session;
    const created = portal.createPortalUserAsAdmin(admin, {
      username,
      password: "UserPass#123",
      role: "customer",
      tenantId,
      autoSwitchSession: true,
    });
    return created.customerSession!;
  }

  it("completes Weixin iLink QR login, auto-binds bot, polls inbound message, and replies with context_token", async () => {
    let qrPollCount = 0;
    let deliveredInbound = false;
    const sentPayloads: Array<{ headers: Record<string, string>; body: Record<string, unknown> }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/ilink/bot/get_bot_qrcode")) {
        return makeJsonResponse({
          qrcode: "qr_token_xyz",
          qrcode_img_content: "https://ilinkai.weixin.qq.com/qr/real_xyz",
        });
      }
      if (url.includes("/ilink/bot/get_qrcode_status")) {
        qrPollCount += 1;
        if (qrPollCount === 1) {
          return makeJsonResponse({ status: "scaned" });
        }
        return makeJsonResponse({
          status: "confirmed",
          bot_token: "ilink_live_secret_token_999",
          ilink_bot_id: "bot_real_01@im.bot",
          ilink_user_id: "wx_user_latiao",
          baseurl: "https://ilinkai.weixin.qq.com",
        });
      }
      if (url.includes("/ilink/bot/getupdates")) {
        if (!deliveredInbound) {
          deliveredInbound = true;
          return makeJsonResponse({
            get_updates_buf: "cursor_2",
            msgs: [
              {
                message_id: "wx_msg_101",
                from_user_id: "wx_user_latiao",
                to_user_id: "bot_real_01@im.bot",
                message_type: 1,
                context_token: "ctx_echo_token_777",
                item_list: [{ type: 1, text_item: { text: "你好微信机器人" } }],
              },
            ],
          });
        }
        await new Promise<void>((resolve) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            resolve();
            return;
          }
          const t = setTimeout(resolve, 200);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        return makeJsonResponse({ get_updates_buf: "cursor_2", msgs: [] });
      }
      if (url.includes("/ilink/bot/sendmessage")) {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        sentPayloads.push({ headers, body });
        return makeJsonResponse({ ret: 0 });
      }
      return makeJsonResponse({ error: "unexpected_url", url }, 404);
    };

    const ilinkClient = new WeixinIlinkClient({
      baseUrl: "https://ilinkai.weixin.qq.com",
      fetchImpl: mockFetch,
      pollTimeoutMs: 5_000,
    });
    const gateway = new ChannelGatewayEngine({
      dataDir: tmpDir,
      portal,
      liveTransport: true,
      ilinkClient,
      dispatchToBot: async (req) => `echo:${req.botId}:${req.text}`,
    });
    await gateway.start();

    try {
      const { session, token } = setupCustomer("wxuser", "tenant_wx");
      const routes = createPortalRoutes({ portal, gateway });

      const call = async (method: string, path: string, body?: unknown) => {
        let status = 200;
        let payload: unknown = null;
        const req = {
          method,
          url: path,
          headers: { cookie: `omb_portal_session=${token}`, "content-type": "application/json" },
        } as unknown as import("node:http").IncomingMessage;
        const res = {
          setHeader() {},
        } as unknown as import("node:http").ServerResponse;
        await routes({
          req,
          res,
          path: path.split("?")[0]!,
          method,
          url: new URL(`http://127.0.0.1${path}`),
          json: (_r: unknown, code: number, data: unknown) => {
            status = code;
            payload = data;
          },
          readBody: async () => body ?? {},
        } as never);
        return { status, payload: payload as Record<string, unknown> };
      };

      const started = await call("POST", "/api/portal/channels/weixin/qr/start", { botId: "bot_wx_helper" });
      expect(started.status).toBe(200);
      const qrSession = started.payload.qrSession as Record<string, unknown>;
      expect(qrSession.qrUrl).toBe("https://ilinkai.weixin.qq.com/qr/real_xyz");
      expect(qrSession.status).toBe("pending");
      expect(qrSession.botToken).toBeUndefined();

      const poll1 = await call(
        "GET",
        `/api/portal/channels/weixin/qr/status?sessionId=${encodeURIComponent(String(qrSession.sessionId))}`,
      );
      expect(poll1.status).toBe(200);
      expect((poll1.payload.qrSession as Record<string, unknown>).status).toBe("scanned");

      const poll2 = await call(
        "GET",
        `/api/portal/channels/weixin/qr/status?sessionId=${encodeURIComponent(String(qrSession.sessionId))}`,
      );
      expect(poll2.status).toBe(200);
      const confirmed = poll2.payload.qrSession as Record<string, unknown>;
      expect(confirmed.status).toBe("confirmed");
      expect(confirmed.ilinkAccountId).toBe("bot_real_01@im.bot");
      expect(confirmed.autoBound).toBe(true);
      expect(confirmed.botToken).toBeUndefined();

      // Token stored strictly in Vault under tenant_wx
      expect(portal.approvals.vault.getSecret("tenant_wx", "channel:weixin:bot_real_01@im.bot:ilink_token")).toBe(
        "ilink_live_secret_token_999",
      );

      // Wait briefly for the background poller to receive and reply to the inbound message
      const deadline = Date.now() + 3_000;
      while (sentPayloads.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }

      expect(sentPayloads.length).toBe(1);
      const sent = sentPayloads[0]!;
      expect(sent.headers.Authorization).toBe("Bearer ilink_live_secret_token_999");
      expect(sent.headers.AuthorizationType).toBe("ilink_bot_token");
      expect(typeof sent.headers["X-WECHAT-UIN"]).toBe("string");
      const msgBody = sent.body.msg as Record<string, unknown>;
      expect(msgBody.to_user_id).toBe("wx_user_latiao");
      expect(msgBody.context_token).toBe("ctx_echo_token_777");
      const items = msgBody.item_list as Array<{ text_item: { text: string } }>;
      expect(items[0]?.text_item.text).toBe("echo:bot_wx_helper:你好微信机器人");
      expect(portal.listChannelBindings(session).length).toBe(1);
    } finally {
      await gateway.stop();
      gateway.close();
    }
  });

  it("connects Feishu WS transport from Vault secret, dispatches inbound event, replies, and stops on unbind", async () => {
    const startedCreds: FeishuAppCredentials[] = [];
    const stoppedApps: string[] = [];
    const replies: Array<{ chatId: string; replyToMessageId: string; text: string }> = [];
    let triggerInbound: ((data: unknown) => Promise<void>) | null = null;

    const factory: FeishuConnectionFactory = (creds, onMessage) => ({
      appId: creds.appId,
      async start() {
        startedCreds.push(creds);
        triggerInbound = async (rawData: unknown) => {
          const parsed = parseFeishuReceiveEvent(creds.appId, rawData);
          if (parsed) await onMessage(parsed);
        };
      },
      async stop() {
        stoppedApps.push(creds.appId);
      },
      async sendReply(target) {
        replies.push(target);
      },
    });

    const gateway = new ChannelGatewayEngine({
      dataDir: tmpDir,
      portal,
      liveTransport: true,
      feishuConnectionFactory: factory,
      dispatchToBot: async (req) => `feishu-ok:${req.botId}:${req.text}`,
    });
    await gateway.start();

    try {
      const { session } = setupCustomer("fsuser", "tenant_fs");
      portal.bindFeishuIdentity(session, "ou_fs_owner");
      const { binding } = portal.createChannelBinding(session, {
        botId: "bot_ops",
        platform: "feishu",
        platformAppId: "cli_live_fs_1",
        platformSecret: "fs_secret_live_1",
        chatId: "oc_live_group_1",
        chatType: "group",
      });

      // Allow async syncLiveConnections to complete
      await new Promise((r) => setTimeout(r, 30));
      expect(startedCreds).toEqual([{ appId: "cli_live_fs_1", appSecret: "fs_secret_live_1" }]);
      expect(triggerInbound).not.toBeNull();

      await triggerInbound!({
        header: { event_id: "evt_live_fs_1" },
        event: {
          sender: { sender_type: "user", sender_id: { open_id: "ou_fs_owner" } },
          message: {
            message_id: "om_live_1",
            chat_id: "oc_live_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: "@_user_1 汇报今日状态" }),
            mentions: [{ key: "@_user_1", name: "Bot" }],
          },
        },
      });

      expect(replies).toEqual([
        {
          chatId: "oc_live_group_1",
          replyToMessageId: "om_live_1",
          text: "feishu-ok:bot_ops:汇报今日状态",
        },
      ]);

      portal.unbindChannelBinding(session, binding.id);
      await new Promise((r) => setTimeout(r, 30));
      expect(stoppedApps).toEqual(["cli_live_fs_1"]);
    } finally {
      await gateway.stop();
      gateway.close();
    }
  });
});
