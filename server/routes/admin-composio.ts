import { z } from "zod";

import type {
  AdminComposioAccount,
  AdminComposioAppStat,
  AdminComposioAuditEntry,
  AdminComposioAuthConfig,
  AdminComposioDailyPoint,
  AdminComposioOverview,
  AdminComposioSettings,
  AdminComposioUserStat,
} from "../../shared/admin-composio.ts";
import type { AdminSession } from "../../shared/portal.ts";
import {
  apiBase,
  deleteConnectedAccount,
  listConnectedAccounts,
  projectAuthConfigs,
  projectHeaders,
  turnOnToolRouter,
  type ConnectedAccountResponse,
  type ProjectAuthConfigs,
} from "../composio-project.ts";
import { prepareProjectSession } from "../composio-session.ts";
import { configured as composioConfigured, connectionMode } from "../composio.ts";
import { loadConfig, saveConfig, type AppConfig } from "../config.ts";
import type { PortalEngine } from "../portal/engine.ts";
import { PASS, type RouteContext } from "./table.ts";

const saveComposioKeySchema = z.object({
  apiKey: z.string().trim().min(1, "请输入 Composio 项目密钥"),
});

const saveComposioSettingsSchema = z.object({
  workspaceName: z.string().trim().max(120).optional(),
  webhookUrl: z.string().trim().max(2048).refine(
    (value) => !value || /^https?:\/\//i.test(value),
    "Webhook 地址需以 https:// 或 http:// 开头",
  ).optional(),
  webhookEvents: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  whiteLabel: z.object({
    enabled: z.boolean(),
    brandName: z.string().trim().max(120),
    logoUrl: z.string().trim().max(2048).refine(
      (value) => !value || /^https?:\/\//i.test(value),
      "Logo 地址需以 https:// 或 http:// 开头",
    ),
    customDomain: z.string().trim().max(253),
  }).optional(),
  ipWhitelist: z.array(z.string().trim().min(1).max(64)).max(100).optional(),
});

const enableToolRouterSchema = z.object({
  toolkit: z.string().trim().min(1),
});

const toolLogItemSchema = z.object({
  id: z.string().optional(),
  toolkit: z.union([z.string(), z.object({ slug: z.string().optional() })]).optional(),
  toolkit_slug: z.string().optional(),
  user_id: z.string().optional(),
  status: z.string().optional(),
  error: z.unknown().optional(),
  is_composio_managed: z.boolean().optional(),
  created_at: z.string().optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
});

export type ComposioToolLogItem = z.infer<typeof toolLogItemSchema>;

const MAX_OVERVIEW_PAGES = 4;
const ALLOWED_DAYS = new Set([1, 7, 30, 90]);
const DAY_MS = 24 * 60 * 60_000;

function keyLast4Of(raw: string | undefined): string | null {
  const trimmed = raw?.trim() ?? "";
  if (trimmed.length < 4) return null;
  return trimmed.slice(-4);
}

function readAdminSettings(cfg: AppConfig): AdminComposioSettings {
  const c = cfg.composio;
  return {
    workspaceName: c?.workspaceName?.trim() || "默认平台工作区",
    webhookUrl: c?.webhookUrl?.trim() || "",
    webhookEvents: Array.isArray(c?.webhookEvents) ? c.webhookEvents : ["connection.active", "connection.expired", "trigger.event"],
    whiteLabel: {
      enabled: c?.whiteLabel?.enabled === true,
      brandName: c?.whiteLabel?.brandName?.trim() || "",
      logoUrl: c?.whiteLabel?.logoUrl?.trim() || "",
      customDomain: c?.whiteLabel?.customDomain?.trim() || "",
    },
    ipWhitelist: Array.isArray(c?.ipWhitelist) ? c.ipWhitelist : [],
  };
}

function normalizeAccount(item: ConnectedAccountResponse): AdminComposioAccount | null {
  const id = item.id?.trim();
  if (!id) return null;
  return {
    id,
    toolkit: item.toolkit?.slug?.trim() || "unknown",
    userId: item.user_id?.trim() || "unknown",
    alias: item.alias?.trim() || null,
    status: item.status?.trim() || "UNKNOWN",
    updatedAt: item.updated_at?.trim() || null,
  };
}

function normalizeAuthConfigs(listing: ProjectAuthConfigs | null): AdminComposioAuthConfig[] {
  if (!listing) return [];
  const items: AdminComposioAuthConfig[] = [];
  for (const [toolkit, cfg] of Object.entries(listing.choices)) {
    items.push({
      id: cfg.id,
      toolkit,
      type: cfg.type,
      toolRouterEnabled: cfg.toolRouter,
      createdAt: "",
    });
  }
  return items.sort((a, b) => a.toolkit.localeCompare(b.toolkit) || a.id.localeCompare(b.id));
}

function toDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseLogTime(item: ComposioToolLogItem): number | null {
  if (typeof item.timestamp === "number" && Number.isFinite(item.timestamp)) {
    return item.timestamp > 1e12 ? item.timestamp : item.timestamp * 1000;
  }
  const raw = typeof item.timestamp === "string" ? item.timestamp : item.created_at;
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function logToolkitOf(item: ComposioToolLogItem): string {
  if (item.toolkit_slug?.trim()) return item.toolkit_slug.trim().toLowerCase();
  if (typeof item.toolkit === "string" && item.toolkit.trim()) return item.toolkit.trim().toLowerCase();
  if (item.toolkit && typeof item.toolkit === "object" && item.toolkit.slug?.trim()) {
    return item.toolkit.slug.trim().toLowerCase();
  }
  return "unknown";
}

function isLogError(item: ComposioToolLogItem): boolean {
  if (item.error) return true;
  const st = item.status?.toUpperCase() ?? "";
  return st === "FAILED" || st === "ERROR";
}

/** Best-effort pull of recent tool execution logs from Composio; silently degrades to empty when unavailable. */
async function fetchToolLogsBestEffort(apiKey: string, rangeStart: number): Promise<ComposioToolLogItem[]> {
  try {
    const params = new URLSearchParams({
      limit: "200",
      from: String(Math.floor(rangeStart / 1000)),
    });
    const res = await fetch(`${apiBase()}/logs/tools?${params}`, {
      headers: projectHeaders(apiKey),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { items?: unknown[]; data?: unknown[] };
    const raw = Array.isArray(body.items) ? body.items : Array.isArray(body.data) ? body.data : [];
    const parsed: ComposioToolLogItem[] = [];
    for (const entry of raw) {
      const result = toolLogItemSchema.safeParse(entry);
      if (result.success) parsed.push(result.data);
    }
    return parsed;
  } catch {
    return [];
  }
}

export function buildComposioOverview(input: {
  configured: boolean;
  mode: "managed" | "self-hosted" | "unavailable";
  keyLast4: string | null;
  projectUserId: string | null;
  projectSessionId?: string | null;
  brokerUrl?: string | null;
  days?: number;
  rawAccounts: ConnectedAccountResponse[];
  rawLogs?: ComposioToolLogItem[];
  authConfigs?: AdminComposioAuthConfig[];
  settings?: AdminComposioSettings;
  auditEntries?: AdminComposioAuditEntry[];
  warning: string | null;
  now?: number;
}): AdminComposioOverview {
  const now = input.now ?? Date.now();
  const days = input.days && ALLOWED_DAYS.has(input.days) ? input.days : 7;
  const rangeEnd = now;
  const rangeStart = now - days * DAY_MS;

  const accounts = input.rawAccounts
    .map(normalizeAccount)
    .filter((entry): entry is AdminComposioAccount => entry !== null);

  let activeAccounts = 0;
  const appMap = new Map<string, { totalCount: number; activeCount: number; toolCalls: number }>();
  const userMap = new Map<string, { totalCount: number; activeCount: number; toolCalls: number; toolkits: Set<string> }>();

  for (const account of accounts) {
    const active = account.status.toUpperCase() === "ACTIVE";
    if (active) activeAccounts += 1;

    const app = appMap.get(account.toolkit) ?? { totalCount: 0, activeCount: 0, toolCalls: 0 };
    app.totalCount += 1;
    if (active) app.activeCount += 1;
    appMap.set(account.toolkit, app);

    const user = userMap.get(account.userId) ?? { totalCount: 0, activeCount: 0, toolCalls: 0, toolkits: new Set<string>() };
    user.totalCount += 1;
    if (active) user.activeCount += 1;
    user.toolkits.add(account.toolkit);
    userMap.set(account.userId, user);
  }

  // Build continuous daily series across the selected window
  const bucketCount = days === 1 ? 1 : Math.min(days, 30);
  const dailyMap = new Map<string, AdminComposioDailyPoint>();
  for (let i = bucketCount - 1; i >= 0; i -= 1) {
    const key = toDayKey(now - i * DAY_MS);
    dailyMap.set(key, { date: key, toolCalls: 0, managedAppCalls: 0, errors: 0 });
  }

  let toolCalls = 0;
  let managedAppCalls = 0;
  let errorCalls = 0;

  for (const log of input.rawLogs ?? []) {
    const at = parseLogTime(log);
    if (at !== null && at < rangeStart) continue;
    toolCalls += 1;
    if (log.is_composio_managed) managedAppCalls += 1;
    const isErr = isLogError(log);
    if (isErr) errorCalls += 1;

    const dayKey = toDayKey(at ?? now);
    const bucket = dailyMap.get(dayKey);
    if (bucket) {
      bucket.toolCalls += 1;
      if (log.is_composio_managed) bucket.managedAppCalls += 1;
      if (isErr) bucket.errors += 1;
    }

    const slug = logToolkitOf(log);
    if (slug !== "unknown") {
      const app = appMap.get(slug) ?? { totalCount: 0, activeCount: 0, toolCalls: 0 };
      app.toolCalls += 1;
      appMap.set(slug, app);
    }

    const uid = log.user_id?.trim();
    if (uid) {
      const user = userMap.get(uid) ?? { totalCount: 0, activeCount: 0, toolCalls: 0, toolkits: new Set<string>() };
      user.toolCalls += 1;
      if (slug !== "unknown") user.toolkits.add(slug);
      userMap.set(uid, user);
    }
  }

  const topApps: AdminComposioAppStat[] = [...appMap.entries()]
    .map(([toolkit, stat]) => ({ toolkit, ...stat }))
    .sort((a, b) => b.toolCalls - a.toolCalls || b.totalCount - a.totalCount || a.toolkit.localeCompare(b.toolkit));

  const topUsers: AdminComposioUserStat[] = [...userMap.entries()]
    .map(([userId, stat]) => ({
      userId,
      totalCount: stat.totalCount,
      activeCount: stat.activeCount,
      toolCalls: stat.toolCalls,
      toolkits: [...stat.toolkits].sort(),
    }))
    .sort((a, b) => b.toolCalls - a.toolCalls || b.totalCount - a.totalCount || a.userId.localeCompare(b.userId));

  const errorRate = toolCalls > 0 ? Math.round((errorCalls / toolCalls) * 1000) / 10 : 0;
  const sessions = input.projectSessionId ? Math.max(1, userMap.size) : userMap.size;

  return {
    configured: input.configured,
    mode: input.mode,
    keyLast4: input.keyLast4,
    projectUserId: input.projectUserId,
    projectSessionId: input.projectSessionId ?? null,
    brokerUrl: input.brokerUrl ?? null,
    days,
    rangeStart,
    rangeEnd,
    metrics: {
      toolCalls,
      managedAppCalls,
      errorRate,
      sessions,
      activeUsers: userMap.size,
      totalAccounts: accounts.length,
      activeAccounts,
      inactiveAccounts: accounts.length - activeAccounts,
      activeApps: appMap.size,
    },
    dailySeries: [...dailyMap.values()],
    topApps,
    topUsers,
    accounts,
    authConfigs: input.authConfigs ?? [],
    settings: input.settings ?? {
      workspaceName: "默认平台工作区",
      webhookUrl: "",
      webhookEvents: ["connection.active", "connection.expired", "trigger.event"],
      whiteLabel: { enabled: false, brandName: "", logoUrl: "", customDomain: "" },
      ipWhitelist: [],
    },
    auditEntries: input.auditEntries ?? [],
    fetchedAt: now,
    warning: input.warning,
  };
}

/** Control-plane Composio management routes (`/api/admin/composio/*`). */
export async function handleAdminComposioRoute(
  ctx: RouteContext,
  _adminSession: AdminSession,
  portal?: PortalEngine,
): Promise<typeof PASS | void> {
  const { req, res, path, method, url, json, readBody } = ctx;
  if (!path.startsWith("/api/admin/composio/")) return PASS;

  if (path === "/api/admin/composio/overview" && method === "GET") {
    const cfg = loadConfig();
    const mode = connectionMode(cfg);
    const isConfigured = composioConfigured(cfg);
    const apiKey = cfg.composio?.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
    const keyLast4 = keyLast4Of(apiKey);
    const requestedDays = Number(url.searchParams.get("days") ?? "7");
    const days = ALLOWED_DAYS.has(requestedDays) ? requestedDays : 7;
    const rangeStart = Date.now() - days * DAY_MS;

    let rawAccounts: ConnectedAccountResponse[] = [];
    let rawLogs: ComposioToolLogItem[] = [];
    let authConfigs: AdminComposioAuthConfig[] = [];
    let warning: string | null = null;

    if (apiKey) {
      let pages = 0;
      const [accountsResult, configsResult, logsResult] = await Promise.allSettled([
        listConnectedAccounts(apiKey, null, [], () => {
          pages += 1;
          return pages >= MAX_OVERVIEW_PAGES;
        }),
        projectAuthConfigs(apiKey, { fresh: url.searchParams.get("fresh") === "1" }),
        fetchToolLogsBestEffort(apiKey, rangeStart),
      ]);

      if (accountsResult.status === "fulfilled") {
        rawAccounts = accountsResult.value;
      } else {
        warning = accountsResult.reason instanceof Error ? accountsResult.reason.message : "无法连接 Composio 接口";
      }

      if (configsResult.status === "fulfilled") {
        authConfigs = normalizeAuthConfigs(configsResult.value);
        if (!warning && configsResult.value.readError) {
          warning = configsResult.value.readError;
        }
      }

      if (logsResult.status === "fulfilled") {
        rawLogs = logsResult.value;
      }
    }

    const auditEntries: AdminComposioAuditEntry[] = portal
      ? portal
          .listAllAudit(undefined, 100)
          .filter((entry) => entry.action.startsWith("composio_"))
          .slice(0, 30)
          .map((entry) => ({
            id: entry.id,
            at: entry.at,
            actorId: entry.actorId,
            action: entry.action,
            reason: entry.reason,
          }))
      : [];

    json(
      res,
      200,
      buildComposioOverview({
        configured: isConfigured,
        mode,
        keyLast4,
        projectUserId: cfg.composio?.userId ?? null,
        projectSessionId: cfg.composio?.sessionId ?? null,
        brokerUrl: process.env.OMB_COMPOSIO_BROKER_URL?.trim() || null,
        days,
        rawAccounts,
        rawLogs,
        authConfigs,
        settings: readAdminSettings(cfg),
        auditEntries,
        warning,
      }),
    );
    return;
  }

  if (path === "/api/admin/composio/key" && method === "PUT") {
    const parsed = saveComposioKeySchema.safeParse(await readBody(req));
    if (!parsed.success) {
      json(res, 400, { error: "invalid_composio_key", message: parsed.error.issues[0]?.message ?? "无效的密钥" });
      return;
    }
    const cfg = loadConfig();
    try {
      const prepared = await prepareProjectSession(parsed.data.apiKey, cfg.composio);
      saveConfig({ composio: { ...cfg.composio, ...prepared } });
      json(res, 200, {
        configured: true,
        mode: "self-hosted",
        keyLast4: keyLast4Of(prepared.apiKey),
        projectUserId: prepared.userId,
        projectSessionId: prepared.sessionId,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "验证 Composio 项目密钥失败";
      json(res, 400, { error: "composio_key_verify_failed", message });
    }
    return;
  }

  if (path === "/api/admin/composio/key" && method === "DELETE") {
    const cfg = loadConfig();
    saveConfig({ composio: { ...cfg.composio, apiKey: "", userId: "", sessionId: "" } });
    const nextCfg = loadConfig();
    json(res, 200, {
      configured: composioConfigured(nextCfg),
      mode: connectionMode(nextCfg),
      keyLast4: null,
    });
    return;
  }

  if (path === "/api/admin/composio/settings" && method === "PUT") {
    const parsed = saveComposioSettingsSchema.safeParse(await readBody(req));
    if (!parsed.success) {
      json(res, 400, { error: "invalid_composio_settings", message: parsed.error.issues[0]?.message ?? "配置格式无效" });
      return;
    }
    const cfg = loadConfig();
    const current = readAdminSettings(cfg);
    const next: AdminComposioSettings = {
      workspaceName: parsed.data.workspaceName ?? current.workspaceName,
      webhookUrl: parsed.data.webhookUrl ?? current.webhookUrl,
      webhookEvents: parsed.data.webhookEvents ?? current.webhookEvents,
      whiteLabel: parsed.data.whiteLabel ?? current.whiteLabel,
      ipWhitelist: parsed.data.ipWhitelist ?? current.ipWhitelist,
    };
    saveConfig({
      composio: {
        ...cfg.composio,
        workspaceName: next.workspaceName,
        webhookUrl: next.webhookUrl,
        webhookEvents: next.webhookEvents,
        whiteLabel: next.whiteLabel,
        ipWhitelist: next.ipWhitelist,
      },
    });
    json(res, 200, { settings: next });
    return;
  }

  const toolRouterMatch = /^\/api\/admin\/composio\/auth-configs\/([^/]+)\/tool-router$/.exec(path);
  if (toolRouterMatch && method === "POST") {
    const parsed = enableToolRouterSchema.safeParse(await readBody(req));
    if (!parsed.success) {
      json(res, 400, { error: "invalid_payload", message: "请提供 toolkit 名称" });
      return;
    }
    const cfg = loadConfig();
    const apiKey = cfg.composio?.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
    if (!apiKey) {
      json(res, 400, { error: "composio_not_configured", message: "尚未配置 Composio 项目密钥" });
      return;
    }
    try {
      const id = decodeURIComponent(toolRouterMatch[1]!);
      await turnOnToolRouter(apiKey, parsed.data.toolkit, { id, type: "custom", toolRouter: false, of: 1, named: false });
      json(res, 200, { ok: true, id, toolkit: parsed.data.toolkit });
    } catch (err) {
      const message = err instanceof Error ? err.message : "启用 Tool Router 失败";
      json(res, 502, { error: "composio_tool_router_failed", message });
    }
    return;
  }

  const revokeMatch = /^\/api\/admin\/composio\/accounts\/([^/]+)$/.exec(path);
  if (revokeMatch && method === "DELETE") {
    const cfg = loadConfig();
    const apiKey = cfg.composio?.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
    if (!apiKey) {
      json(res, 400, { error: "composio_not_configured", message: "尚未配置 Composio 项目密钥" });
      return;
    }
    try {
      const accountId = decodeURIComponent(revokeMatch[1]!);
      await deleteConnectedAccount(apiKey, accountId);
      json(res, 200, { ok: true, id: accountId });
    } catch (err) {
      const message = err instanceof Error ? err.message : "吊销连接失败";
      json(res, 502, { error: "composio_revoke_failed", message });
    }
    return;
  }

  return PASS;
}
