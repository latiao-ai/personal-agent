import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createApprovalHost } from "../approvals/host.ts";
import { createVisibilityHost } from "../host/visibility-host.ts";
import { createIsolationHost } from "../isolation/host.ts";
import { createMemorySkillHost } from "../memory-skill/host.ts";
import { createPatrolHost } from "../patrol/host.ts";
import { resolveRequestAuth } from "../request-auth.ts";
import { SessionRegistry } from "../sessions.ts";
import type { BotRecord } from "../store.ts";
import { createTicketHost } from "../tickets/host.ts";
import { createPortalHost } from "./host.ts";
import { assignLegacyBotsToTenantTest, provisionTenantPrimaryBot, type TenantBotStore } from "./tenant-bots.ts";

function makeFakeStore(initialBots: Array<{ id: string; name: string; defaultBot?: Record<string, never>; soul?: string; title?: string }>): TenantBotStore & {
  messages: Map<string, Array<{ role: string; text: string }>>;
} {
  const bots: BotRecord[] = initialBots.map((b, i) => ({
    id: b.id,
    threadId: `thread_${b.id}`,
    name: b.name,
    title: b.title ?? "",
    description: "",
    soul: b.soul ?? "",
    soulHash: "",
    notifications: true,
    color: "chrome",
    unread: false,
    modelSelection: { instanceId: "default", model: "default" },
    resumeCursors: {},
    createdAt: 1_700_000_000_000 + i,
    ...(b.defaultBot ? { defaultBot: b.defaultBot } : {}),
    tasks: [],
  }) as unknown as BotRecord);

  const messages = new Map<string, Array<{ role: string; text: string }>>();
  for (const b of bots) {
    messages.set(b.threadId, [{ role: "user", text: `secret history of ${b.id}` }]);
  }

  return {
    get bots() {
      return bots;
    },
    messages,
    bot(id: string) {
      return bots.find((b) => b.id === id) ?? null;
    },
    createBot(profile = {}, opts = {}) {
      const id = opts.id ?? `bot_${bots.length + 1}`;
      const bot = {
        id,
        threadId: opts.threadId ?? `thread_${id}`,
        name: profile.name ?? "MausBot",
        title: profile.title ?? "",
        description: profile.description ?? "",
        soul: profile.soul ?? "",
        soulHash: "",
        notifications: true,
        color: profile.color ?? "chrome",
        unread: false,
        modelSelection: profile.modelSelection ?? { instanceId: "default", model: "default" },
        resumeCursors: {},
        createdAt: Date.now(),
        ...(profile.cwd ? { cwd: profile.cwd } : {}),
        tasks: [],
      } as unknown as BotRecord;
      bots.unshift(bot);
      messages.set(bot.threadId, []);
      return bot;
    },
  };
}

describe("tenant bot isolation: test sees legacy bots, new users get one empty independent primary bot", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("assigns legacy bots to tenant_test, provisions isolated empty primary bot for new users, and filters visibility", () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-tenant-iso-"));
    dirs.push(dir);

    const store = makeFakeStore([
      { id: "mausbot", name: "MausBot", defaultBot: {}, soul: "Lead template soul", title: "主助手" },
      { id: "dr-eggbot", name: "dr eggbot" },
      { id: "projects-manager", name: "Projects Manager" },
      { id: "cosmo", name: "Cosmo" },
    ]);

    const tickets = createTicketHost(dir);
    const approvals = createApprovalHost(dir);
    const patrol = createPatrolHost(dir, { tickets: tickets.engine, approvals: approvals.engine });
    const memorySkill = createMemorySkillHost(dir);
    const isolation = createIsolationHost(dir, { memorySkill: memorySkill.engine, vault: approvals.engine.vault });
    const portal = createPortalHost(dir, {
      tickets: tickets.engine,
      approvals: approvals.engine,
      patrol: patrol.engine,
      memorySkill: memorySkill.engine,
      isolation: isolation.engine,
      autoStartGateway: false,
      onProvisionTenantBots: ({ tenantId, workDirRoot }) => {
        provisionTenantPrimaryBot(store, isolation.engine, { tenantId, workDirRoot });
      },
    });
    portal.engine.createAdminAccount("bootstrap", {
      username: "ops_root",
      password: "RootPassword#123",
    });

    const admin = portal.engine.loginUnified("ops_root", "RootPassword#123");
    expect(admin.kind).toBe("admin");
    if (admin.kind !== "admin") throw new Error("expected admin");

    // 1. Create `test` account -> tenant_test claims all 4 legacy bots
    const testCreated = portal.engine.createPortalUserAsAdmin(admin.session, {
      username: "test",
      password: "test123",
      role: "customer",
      autoSwitchSession: false,
    });
    expect(testCreated.user.tenantId).toBe("tenant_test");
    const testBots = isolation.engine.store.listBotProfiles("tenant_test").map((b) => b.botId);
    expect(new Set(testBots)).toEqual(new Set(["mausbot", "dr-eggbot", "projects-manager", "cosmo"]));

    // 2. Create `newuser` account -> tenant_newuser gets 1 brand-new independent empty primary bot
    const newCreated = portal.engine.createPortalUserAsAdmin(admin.session, {
      username: "newuser",
      password: "newuser123",
      role: "customer",
      autoSwitchSession: false,
    });
    expect(newCreated.user.tenantId).toBe("tenant_newuser");
    const newBots = isolation.engine.store.listBotProfiles("tenant_newuser");
    expect(newBots).toHaveLength(1);
    const newBotId = newBots[0]!.botId;
    expect(newBotId).not.toBe("mausbot");
    expect(testBots).not.toContain(newBotId);

    const newBotRecord = store.bot(newBotId)!;
    expect(newBotRecord.name).toBe("MausBot");
    expect(newBotRecord.soul).toBe("Lead template soul");
    expect(newBotRecord.cwd).toBeTruthy();
    expect(existsSync(newBotRecord.cwd!)).toBe(true);
    // Zero messages copied from test's MausBot
    expect(store.messages.get(newBotRecord.threadId)).toEqual([]);

    // Re-running legacy assignment never steals newuser's bot into tenant_test
    expect(assignLegacyBotsToTenantTest(store, isolation.engine)).toBe(0);
    expect(isolation.engine.store.listBotProfiles("tenant_test").map((b) => b.botId)).not.toContain(newBotId);

    // 3. Login as test and newuser -> verify redirectTo "/" and request-auth + visibility filtering
    const testLogin = portal.engine.loginUnified("test", "test123");
    const newLogin = portal.engine.loginUnified("newuser", "newuser123");
    expect(testLogin.redirectTo).toBe("/");
    expect(newLogin.redirectTo).toBe("/");

    const sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
    const makeReq = (cookieToken: string): IncomingMessage =>
      ({
        method: "GET",
        headers: {
          host: "127.0.0.1:5199",
          cookie: `omb_portal_session=${cookieToken}`,
          "user-agent": "Mozilla/5.0",
        },
        socket: { remoteAddress: "127.0.0.1" },
      }) as unknown as IncomingMessage;

    const testAuth = resolveRequestAuth(makeReq(testLogin.token), {
      sessions,
      cookieName: "omb_session_test",
      streamPath: "/api/events",
      url: new URL("http://127.0.0.1:5199/api/bots"),
      trustLocalBrowser: true,
      portalCustomer: (r) => {
        const raw = String(r.headers.cookie ?? "").replace("omb_portal_session=", "");
        return portal.engine.authenticateCustomer(raw);
      },
    }).auth;
    const newAuth = resolveRequestAuth(makeReq(newLogin.token), {
      sessions,
      cookieName: "omb_session_test",
      streamPath: "/api/events",
      url: new URL("http://127.0.0.1:5199/api/bots"),
      trustLocalBrowser: true,
      portalCustomer: (r) => {
        const raw = String(r.headers.cookie ?? "").replace("omb_portal_session=", "");
        return portal.engine.authenticateCustomer(raw);
      },
    }).auth;

    expect(testAuth?.kind).toBe("session");
    expect(newAuth?.kind).toBe("session");
    if (testAuth?.kind !== "session" || newAuth?.kind !== "session") throw new Error("expected session auth");
    expect(testAuth.portalTenantId).toBe("tenant_test");
    expect(newAuth.portalTenantId).toBe("tenant_newuser");

    const visibility = createVisibilityHost({
      store: () => ({
        bots: store.bots,
        groups: [],
        bot: (id) => store.bot(id),
        group: () => undefined,
        botByThread: (tid) => store.bots.find((b) => b.threadId === tid) ?? null,
        groupByThread: () => undefined,
        patchGroup: () => null,
      }),
      routines: () => null,
      team: false,
      audiencesFor: () => undefined,
      threadsReferencing: () => [],
      tenantBotIds: (tid) => new Set(isolation.engine.store.listBotProfiles(tid).map((b) => b.botId)),
    });

    const testVisible = visibility.visibleTo(visibility.viewerFor(testAuth));
    const newVisible = visibility.visibleTo(visibility.viewerFor(newAuth));

    expect(store.bots.filter((b) => testVisible.bot(b.id)).map((b) => b.id).sort()).toEqual(
      ["cosmo", "dr-eggbot", "mausbot", "projects-manager"],
    );
    expect(store.bots.filter((b) => newVisible.bot(b.id)).map((b) => b.id)).toEqual([newBotId]);
    expect(newVisible.bot("mausbot")).toBe(false);
    expect(newVisible.thread("thread_mausbot")).toBe(false);
    expect(testVisible.bot(newBotId)).toBe(false);

    // 4. Customer with tenantRole="member" still gets full workspace admin scopes within their own tenant
    portal.engine.createPortalUserAsAdmin(admin.session, {
      username: "memberuser",
      password: "memberuser123",
      role: "customer",
      tenantRole: "member",
      autoSwitchSession: false,
    });
    const memberLogin = portal.engine.loginUnified("memberuser", "memberuser123");
    expect(memberLogin.kind).toBe("customer");
    const memberReq = (method: string): IncomingMessage =>
      ({
        method,
        headers: {
          host: "127.0.0.1:5199",
          cookie: `omb_portal_session=${memberLogin.token}`,
          "user-agent": "Mozilla/5.0",
        },
        socket: { remoteAddress: "127.0.0.1" },
      }) as unknown as IncomingMessage;
    const memberGate = resolveRequestAuth(memberReq("POST"), {
      sessions,
      cookieName: "omb_session_test",
      streamPath: "/api/events",
      url: new URL("http://127.0.0.1:5199/api/workspace-backup/export"),
      trustLocalBrowser: true,
      portalCustomer: (r) => {
        const raw = String(r.headers.cookie ?? "").replace("omb_portal_session=", "");
        return portal.engine.authenticateCustomer(raw);
      },
    });
    expect(memberGate.auth?.kind).toBe("session");
    if (memberGate.auth?.kind !== "session") throw new Error("expected session auth");
    expect(memberGate.auth.scopes).toEqual(["admin", "client"]);
    expect(memberGate.auth.portalTenantId).toBe("tenant_memberuser");
    const memberVisible = visibility.visibleTo(visibility.viewerFor(memberGate.auth));
    expect(memberVisible.bot("mausbot")).toBe(false);

    // 5. deleteBotProfile removes a deleted bot from vm_bots
    isolation.engine.store.deleteBotProfile(newBotId);
    expect(isolation.engine.store.listBotProfiles("tenant_newuser")).toEqual([]);

    portal.close();
    isolation.close();
    memorySkill.close();
    patrol.close();
    approvals.close();
    tickets.close();
  });
});
