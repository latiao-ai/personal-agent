import { describe, expect, it } from "vitest";

import { buildComposioOverview } from "./admin-composio.ts";

describe("buildComposioOverview", () => {
  it("aggregates active/inactive accounts, daily tool call metrics, top apps, and top users", () => {
    const now = Date.parse("2026-11-30T12:00:00Z");
    const overview = buildComposioOverview({
      configured: true,
      mode: "self-hosted",
      keyLast4: "9a8b",
      projectUserId: "openmausbot_admin",
      projectSessionId: "sess_123",
      days: 7,
      now,
      warning: null,
      rawAccounts: [
        { id: "ca_1", user_id: "tenant_a", toolkit: { slug: "gmail" }, alias: "work", status: "ACTIVE", updated_at: "2026-11-30T08:00:00Z" },
        { id: "ca_2", user_id: "tenant_a", toolkit: { slug: "github" }, alias: null, status: "ACTIVE", updated_at: "2026-11-30T09:00:00Z" },
        { id: "ca_3", user_id: "tenant_b", toolkit: { slug: "gmail" }, alias: null, status: "EXPIRED", updated_at: "2026-11-29T08:00:00Z" },
        { id: "", user_id: "ignored", toolkit: { slug: "slack" }, status: "ACTIVE" },
      ],
      rawLogs: [
        { id: "l1", toolkit_slug: "gmail", user_id: "tenant_a", status: "SUCCESS", is_composio_managed: true, created_at: "2026-11-30T10:00:00Z" },
        { id: "l2", toolkit_slug: "gmail", user_id: "tenant_a", status: "FAILED", is_composio_managed: true, created_at: "2026-11-30T11:00:00Z" },
        { id: "l3", toolkit_slug: "github", user_id: "tenant_b", status: "SUCCESS", is_composio_managed: false, created_at: "2026-11-29T10:00:00Z" },
      ],
    });

    expect(overview.configured).toBe(true);
    expect(overview.keyLast4).toBe("9a8b");
    expect(overview.days).toBe(7);
    expect(overview.dailySeries).toHaveLength(7);
    expect(overview.metrics).toEqual({
      toolCalls: 3,
      managedAppCalls: 2,
      errorRate: 33.3,
      sessions: 2,
      activeUsers: 2,
      totalAccounts: 3,
      activeAccounts: 2,
      inactiveAccounts: 1,
      activeApps: 2,
    });
    expect(overview.topApps).toEqual([
      { toolkit: "gmail", totalCount: 2, activeCount: 1, toolCalls: 2 },
      { toolkit: "github", totalCount: 1, activeCount: 1, toolCalls: 1 },
    ]);
    expect(overview.topUsers).toEqual([
      { userId: "tenant_a", totalCount: 2, activeCount: 2, toolCalls: 2, toolkits: ["github", "gmail"] },
      { userId: "tenant_b", totalCount: 1, activeCount: 0, toolCalls: 1, toolkits: ["github", "gmail"] },
    ]);
    expect(overview.accounts).toHaveLength(3);
  });

  it("returns zeroed metrics and preserves warning when unconfigured or unreachable", () => {
    const overview = buildComposioOverview({
      configured: false,
      mode: "unavailable",
      keyLast4: null,
      projectUserId: null,
      rawAccounts: [],
      warning: "network timeout",
      now: Date.parse("2026-11-30T12:00:00Z"),
    });

    expect(overview.metrics).toEqual({
      toolCalls: 0,
      managedAppCalls: 0,
      errorRate: 0,
      sessions: 0,
      activeUsers: 0,
      totalAccounts: 0,
      activeAccounts: 0,
      inactiveAccounts: 0,
      activeApps: 0,
    });
    expect(overview.warning).toBe("network timeout");
  });
});
