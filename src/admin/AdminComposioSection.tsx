import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Blocks,
  Calendar,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Link2Off,
  Loader2,
  Palette,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  Webhook,
} from "lucide-react";

import type { AdminComposioOverview, AdminComposioSettings } from "../../shared/admin-composio";
import { useSearchInputGuard } from "@/lib/search-input-guard";
import {
  ComposioApiKeysPanel,
  ComposioAuthConfigsPanel,
  ComposioGeneralSecurityPanel,
  ComposioWebhooksPanel,
  ComposioWhiteLabelPanel,
} from "./AdminComposioConfigPanels";

interface AdminComposioSectionProps {
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

type ComposioTab = "usage" | "accounts" | "apikeys" | "authconfigs" | "webhooks" | "whitelabel" | "general";
type UsageSubTab = "overview" | "users";
type MetricMode = "all" | "toolCalls" | "managedAppCalls" | "errors";

const DAY_OPTIONS = [
  { value: 1, label: "近 24 小时" },
  { value: 7, label: "近 7 天" },
  { value: 30, label: "近 30 天" },
  { value: 90, label: "近 90 天" },
] as const;

async function composioApi<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json", ...init?.headers },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) {
    throw new Error(data.message || data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function statusLabel(status: string): { text: string; tone: "ok" | "warn" | "bad" } {
  const upper = status.toUpperCase();
  if (upper === "ACTIVE") return { text: "正常", tone: "ok" };
  if (upper === "INITIATED" || upper === "INITIALIZING" || upper === "PENDING") {
    return { text: "授权中", tone: "warn" };
  }
  if (upper === "EXPIRED") return { text: "已过期", tone: "bad" };
  if (upper === "FAILED") return { text: "失败", tone: "bad" };
  return { text: status, tone: "warn" };
}

function modeBadge(mode: AdminComposioOverview["mode"], configured: boolean): { label: string; active: boolean } {
  if (!configured || mode === "unavailable") return { label: "未配置", active: false };
  if (mode === "managed") return { label: "平台托管", active: true };
  return { label: "已配置 · 项目密钥", active: true };
}

function formatShortDate(ms: number): string {
  return new Date(ms).toLocaleDateString("zh-CN", { month: "short", day: "numeric" });
}

export function AdminComposioSection({ onNotify, onError }: AdminComposioSectionProps) {
  const [tab, setTab] = useState<ComposioTab>("usage");
  const [usageSubTab, setUsageSubTab] = useState<UsageSubTab>("overview");
  const [days, setDays] = useState<number>(7);
  const [metricMode, setMetricMode] = useState<MetricMode>("all");

  const [overview, setOverview] = useState<AdminComposioOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Accounts filter
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const searchGuard = useSearchInputGuard();

  const loadOverview = useCallback(
    async (opts?: { silent?: boolean; fresh?: boolean; nextDays?: number }) => {
      const targetDays = opts?.nextDays ?? days;
      if (opts?.silent) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const qs = new URLSearchParams({ days: String(targetDays) });
        if (opts?.fresh) qs.set("fresh", "1");
        const data = await composioApi<AdminComposioOverview>(`/api/admin/composio/overview?${qs}`);
        setOverview(data);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "加载 Composio 状态失败";
        setLoadError(msg);
        onError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [days, onError],
  );

  useEffect(() => {
    void loadOverview({ silent: Boolean(overview) });
  }, [days]); // eslint-disable-line react-hooks/exhaustive-deps

  const filteredAccounts = useMemo(() => {
    if (!overview) return [];
    const q = query.trim().toLowerCase();
    return overview.accounts.filter((item) => {
      const isActive = item.status.toUpperCase() === "ACTIVE";
      if (statusFilter === "active" && !isActive) return false;
      if (statusFilter === "inactive" && isActive) return false;
      if (!q) return true;
      return (
        item.toolkit.toLowerCase().includes(q) ||
        item.userId.toLowerCase().includes(q) ||
        (item.alias ?? "").toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q)
      );
    });
  }, [overview, query, statusFilter]);

  const handleSaveKey = async (apiKey: string) => {
    try {
      await composioApi("/api/admin/composio/key", {
        method: "PUT",
        body: JSON.stringify({ apiKey }),
      });
      onNotify("Composio 项目密钥已验证并保存");
      await loadOverview({ silent: true, fresh: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存 Composio 密钥失败");
      throw err;
    }
  };

  const handleRemoveKey = async () => {
    try {
      await composioApi("/api/admin/composio/key", { method: "DELETE" });
      onNotify("Composio 项目密钥已移除");
      await loadOverview({ silent: true, fresh: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : "移除 Composio 密钥失败");
      throw err;
    }
  };

  const handleSaveSettings = async (patch: Partial<AdminComposioSettings>) => {
    try {
      const res = await composioApi<{ settings: AdminComposioSettings }>("/api/admin/composio/settings", {
        method: "PUT",
        body: JSON.stringify(patch),
      });
      setOverview((prev) => (prev ? { ...prev, settings: res.settings } : prev));
      onNotify("Composio 平台配置已保存");
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存配置失败");
      throw err;
    }
  };

  const handleEnableToolRouter = async (id: string, toolkit: string) => {
    try {
      await composioApi(`/api/admin/composio/auth-configs/${encodeURIComponent(id)}/tool-router`, {
        method: "POST",
        body: JSON.stringify({ toolkit }),
      });
      onNotify(`已为 ${toolkit} 启用 Tool Router`);
      await loadOverview({ silent: true, fresh: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : "启用 Tool Router 失败");
    }
  };

  const handleRevokeAccount = async (accountId: string) => {
    setRevokingId(accountId);
    try {
      await composioApi(`/api/admin/composio/accounts/${encodeURIComponent(accountId)}`, {
        method: "DELETE",
      });
      setRevokeTarget(null);
      onNotify(`已吊销连接 ${accountId}`);
      await loadOverview({ silent: true, fresh: true });
    } catch (err) {
      onError(err instanceof Error ? err.message : "吊销连接失败");
    } finally {
      setRevokingId(null);
    }
  };

  const badge = overview
    ? modeBadge(overview.mode, overview.configured)
    : loadError
      ? { label: "未连接后端", active: false }
      : { label: "加载中", active: false };

  const seriesMax = useMemo(() => {
    if (!overview) return 1;
    let peak = 0;
    for (const point of overview.dailySeries) {
      const val =
        metricMode === "managedAppCalls"
          ? point.managedAppCalls
          : metricMode === "errors"
            ? point.errors
            : point.toolCalls;
      if (val > peak) peak = val;
    }
    return peak;
  }, [overview, metricMode]);

  const hasChartData = seriesMax > 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">
              Composio 应用集成
            </h2>
            <span
              className={
                badge.active
                  ? "inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-[11px] font-medium text-ink"
                  : "inline-flex items-center gap-1 rounded-full bg-inset px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary"
              }
            >
              {badge.active && <CheckCircle2 className="w-3 h-3 text-success" aria-hidden="true" />}
              {badge.label}
            </span>
          </div>
          <p className="mt-1 text-[13px] text-ink-secondary">
            工作区：{overview?.settings.workspaceName ?? "默认平台工作区"} · 统一管理多租户 OAuth 连接、用量统计、授权配置、Webhooks 与白标定制。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <a
            href="https://dashboard.composio.dev/~/project/settings/api-keys"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-control px-3 py-1.5 text-[12px] font-medium text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
          >
            官方控制台
            <ExternalLink className="w-3 h-3" aria-hidden="true" />
          </a>
          <button
            type="button"
            disabled={refreshing || loading}
            onClick={() => void loadOverview({ silent: true, fresh: true })}
            className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-control px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-ink/[0.06] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            刷新
          </button>
        </div>
      </div>

      {/* Primary Sub-tabs (mirroring Composio Console) */}
      <div className="flex flex-wrap items-center gap-1 border-b border-hairline" role="tablist" aria-label="Composio 管理分栏">
        {(
          [
            { id: "usage", label: "用量总览", icon: Activity },
            { id: "accounts", label: `已连接账号${overview ? ` (${overview.metrics.totalAccounts})` : ""}`, icon: Blocks },
            { id: "apikeys", label: "API 密钥", icon: KeyRound },
            { id: "authconfigs", label: `应用授权配置${overview ? ` (${overview.authConfigs.length})` : ""}`, icon: Settings2 },
            { id: "webhooks", label: "Webhooks", icon: Webhook },
            { id: "whitelabel", label: "白标定制", icon: Palette },
            { id: "general", label: "常规与安全", icon: Shield },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(item.id)}
              className={
                selected
                  ? "inline-flex items-center gap-1.5 border-b-2 border-ink px-3 py-2 text-[13px] font-medium text-ink -mb-px"
                  : "inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-[13px] font-medium text-ink-secondary hover:text-ink -mb-px"
              }
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Recovery card when backend hasn't been restarted yet */}
      {!overview && loadError && (
        <div className="rounded-xl border border-danger/30 bg-card p-6 space-y-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-danger">
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            无法加载 Composio 管理接口（{loadError}）
          </div>
          <p className="text-[13px] text-ink-secondary leading-5">
            {loadError === "admin_route_not_found"
              ? "当前运行中的后端服务还是旧进程，尚未加载新增的 /api/admin/composio/* 路由。请重启控制面服务端后点击下方「重新加载」。"
              : "请检查控制面后端服务状态及管理员登录态后重试。"}
          </p>
          <button
            type="button"
            onClick={() => void loadOverview({ fresh: true })}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[12px] font-medium"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            重新加载
          </button>
        </div>
      )}

      {/* Unconfigured Callout */}
      {overview && !overview.configured && tab !== "apikeys" && (
        <div className="rounded-xl border border-hairline bg-card p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-[14px] font-medium text-ink">尚未配置平台 Composio 项目密钥</div>
            <div className="text-[12px] text-ink-secondary">
              管理员在此配置一次密钥后，所有租户即可在各自 microVM 中一键连接 Gmail、GitHub、Slack 等外部应用。
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTab("apikeys")}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            前往配置 API 密钥
          </button>
        </div>
      )}

      {overview?.warning && (
        <div className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-2.5 text-[13px] text-ink flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 text-warning" aria-hidden="true" />
          <span>拉取 Composio 实时数据受限：{overview.warning}</span>
        </div>
      )}

      {loading && !overview && !loadError ? (
        <div className="rounded-xl border border-hairline bg-card p-10 flex items-center justify-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          正在加载 Composio 控制台数据…
        </div>
      ) : null}

      {/* Tab 1: Usage (Overview / Users) */}
      {overview && tab === "usage" && (
        <div className="space-y-5">
          {/* Sub-tabs + Date Range & Metrics Toolbar (matching official Usage page) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center rounded-lg border border-hairline bg-inset p-0.5">
              {(
                [
                  { id: "overview", label: "概览" },
                  { id: "users", label: `用户明细 (${overview.topUsers.length})` },
                ] as const
              ).map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setUsageSubTab(sub.id)}
                  className={
                    usageSubTab === sub.id
                      ? "rounded-md bg-card px-3 py-1 text-[12px] font-medium text-ink shadow-xs"
                      : "rounded-md px-3 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink"
                  }
                >
                  {sub.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-[12px] text-ink-secondary">
                <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                <span>时间范围</span>
                <select
                  aria-label="统计时间范围"
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  className="bg-transparent font-medium text-ink focus:outline-none"
                >
                  {DAY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-card px-2.5 py-1.5 text-[12px] text-ink-secondary">
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span>图表指标</span>
                <select
                  aria-label="图表展示指标"
                  value={metricMode}
                  onChange={(e) => setMetricMode(e.target.value as MetricMode)}
                  className="bg-transparent font-medium text-ink focus:outline-none"
                >
                  <option value="all">工具调用 + 托管应用</option>
                  <option value="toolCalls">仅工具调用次数</option>
                  <option value="managedAppCalls">仅托管应用调用</option>
                  <option value="errors">仅错误次数</option>
                </select>
              </label>
            </div>
          </div>

          {usageSubTab === "overview" ? (
            <>
              {/* 5 KPI Cards matching official Composio Usage page */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {[
                  { label: "工具调用次数", value: String(overview.metrics.toolCalls), hint: `近 ${overview.days} 天累计` },
                  { label: "托管应用调用", value: String(overview.metrics.managedAppCalls), hint: "Composio 托管 OAuth" },
                  { label: "错误率", value: `${overview.metrics.errorRate}%`, hint: "失败调用占比" },
                  { label: "会话数", value: String(overview.metrics.sessions), hint: "Tool Router 会话" },
                  { label: "活跃用户", value: String(overview.metrics.activeUsers), hint: `共 ${overview.metrics.activeAccounts} 个正常连接` },
                ].map((card) => (
                  <div key={card.label} className="rounded-xl border border-hairline bg-card p-4 space-y-1">
                    <div className="text-[12px] text-ink-secondary">{card.label}</div>
                    <div className="text-[24px] font-semibold tracking-tight tabular-nums text-ink">{card.value}</div>
                    <div className="text-[11px] text-ink-tertiary">{card.hint}</div>
                  </div>
                ))}
              </div>

              {/* Tool Calls Daily Trend Chart */}
              <div className="rounded-xl border border-hairline bg-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-[14px] font-semibold text-ink">工具调用趋势</h3>
                    <p className="text-[12px] text-ink-tertiary tabular-nums">
                      按日统计 · {formatShortDate(overview.rangeStart)} — {formatShortDate(overview.rangeEnd)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-ink-tertiary">
                    <span>已连接账号 {overview.metrics.totalAccounts}</span>
                    <span>·</span>
                    <span>已接入应用 {overview.metrics.activeApps}</span>
                  </div>
                </div>

                {!hasChartData ? (
                  <div className="py-14 text-center text-[13px] text-ink-tertiary">
                    所选时间范围内暂无工具调用记录。
                  </div>
                ) : (
                  <div className="pt-2">
                    <div className="flex items-end gap-1.5 h-44">
                      {overview.dailySeries.map((point) => {
                        const value =
                          metricMode === "managedAppCalls"
                            ? point.managedAppCalls
                            : metricMode === "errors"
                              ? point.errors
                              : point.toolCalls;
                        const heightPct = value > 0 ? Math.max(8, Math.round((value / seriesMax) * 100)) : 2;
                        return (
                          <div key={point.date} className="flex-1 min-w-0 flex flex-col items-center gap-1.5 h-full justify-end">
                            <div
                              title={`${point.date}：调用 ${point.toolCalls} 次，托管 ${point.managedAppCalls} 次，错误 ${point.errors} 次`}
                              className={
                                value > 0
                                  ? "w-full max-w-9 rounded-t-md bg-ink/80 transition-all"
                                  : "w-full max-w-9 rounded-t-md bg-inset"
                              }
                              style={{ height: `${heightPct}%` }}
                            />
                            <span className="text-[10px] text-ink-tertiary tabular-nums truncate w-full text-center">
                              {point.date.slice(5)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom 2-column: Top Apps & Top Users */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-hairline bg-card p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold text-ink">热门应用（Top Apps）</h3>
                    <span className="text-[11px] text-ink-tertiary">调用 / 连接数</span>
                  </div>
                  {overview.topApps.length === 0 ? (
                    <div className="py-10 text-center text-[13px] text-ink-tertiary">
                      当前工作区暂无应用调用或连接记录。
                    </div>
                  ) : (
                    <ul className="divide-y divide-hairline">
                      {overview.topApps.slice(0, 8).map((app) => (
                        <li key={app.toolkit} className="py-2.5 flex items-center justify-between gap-2 text-[13px]">
                          <span className="font-medium text-ink truncate">{app.toolkit}</span>
                          <span className="text-[12px] text-ink-secondary tabular-nums shrink-0">
                            {app.toolCalls} 次调用 · {app.activeCount}/{app.totalCount} 连接
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-hairline bg-card p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold text-ink flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5 text-ink-secondary" aria-hidden="true" />
                      活跃租户 / 用户（Top Users）
                    </h3>
                    <span className="text-[11px] text-ink-tertiary">调用 / 连接数</span>
                  </div>
                  {overview.topUsers.length === 0 ? (
                    <div className="py-10 text-center text-[13px] text-ink-tertiary">
                      所选时间范围内暂无终端用户活动。
                    </div>
                  ) : (
                    <ul className="divide-y divide-hairline">
                      {overview.topUsers.slice(0, 8).map((user) => (
                        <li key={user.userId} className="py-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[13px]">
                            <span className="font-mono text-[12px] text-ink truncate">{user.userId}</span>
                            <span className="text-[12px] text-ink-secondary tabular-nums shrink-0">
                              {user.toolCalls} 次调用 · {user.totalCount} 连接
                            </span>
                          </div>
                          <div className="text-[11px] text-ink-tertiary truncate">
                            应用：{user.toolkits.join("、") || "无"}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          ) : (
            /* Usage -> Users detailed table */
            <div className="rounded-xl border border-hairline bg-card overflow-hidden">
              {overview.topUsers.length === 0 ? (
                <div className="p-10 text-center text-[13px] text-ink-tertiary">暂无终端用户连接与调用数据。</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-hairline bg-panel text-[12px] text-ink-secondary">
                        <th className="py-2.5 px-4 font-medium">用户 / 租户 ID</th>
                        <th className="py-2.5 px-4 font-medium">已接入应用</th>
                        <th className="py-2.5 px-4 font-medium">正常 / 总连接</th>
                        <th className="py-2.5 px-4 font-medium">工具调用次数</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-hairline">
                      {overview.topUsers.map((user) => (
                        <tr key={user.userId}>
                          <td className="py-2.5 px-4 font-mono text-[12px] text-ink">{user.userId}</td>
                          <td className="py-2.5 px-4 text-[12px] text-ink-secondary">{user.toolkits.join("、") || "—"}</td>
                          <td className="py-2.5 px-4 tabular-nums text-ink-secondary">
                            {user.activeCount} / {user.totalCount}
                          </td>
                          <td className="py-2.5 px-4 tabular-nums font-medium text-ink">{user.toolCalls}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Connected Accounts */}
      {overview && tab === "accounts" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-52 max-w-sm">
              <Search
                className="w-3.5 h-3.5 text-ink-tertiary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                {...searchGuard}
                name="admin-composio-accounts-filter"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索应用名、用户 ID 或别名"
                className="w-full rounded-lg border border-hairline bg-inset pl-8 pr-3 py-1.5 text-[13px] text-ink placeholder:text-ink-tertiary"
              />
            </label>
            <select
              aria-label="按连接状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}
              className="rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
            >
              <option value="all">全部状态</option>
              <option value="active">仅正常</option>
              <option value="inactive">仅异常 / 过期</option>
            </select>
          </div>

          {filteredAccounts.length === 0 ? (
            <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-ink-tertiary">
              {overview.accounts.length === 0 ? "当前没有已连接的外部应用账号。" : "没有符合筛选条件的连接记录。"}
            </div>
          ) : (
            <div className="rounded-xl border border-hairline bg-card divide-y divide-hairline overflow-hidden">
              {filteredAccounts.map((account) => {
                const st = statusLabel(account.status);
                return (
                  <div key={account.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-medium text-ink">{account.toolkit}</span>
                        {account.alias && (
                          <span className="rounded-full bg-inset px-2 py-0.5 text-[11px] text-ink-secondary">
                            {account.alias}
                          </span>
                        )}
                        <span
                          className={
                            st.tone === "ok"
                              ? "rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-ink"
                              : st.tone === "bad"
                                ? "rounded-full bg-danger/15 px-2 py-0.5 text-[11px] font-medium text-danger"
                                : "rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-ink"
                          }
                        >
                          {st.text}
                        </span>
                      </div>
                      <div className="text-[12px] text-ink-secondary font-mono truncate">
                        用户：{account.userId} · 连接 ID：{account.id}
                      </div>
                      {account.updatedAt && (
                        <div className="text-[11px] text-ink-tertiary tabular-nums">
                          更新时间：{new Date(account.updatedAt).toLocaleString()}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {revokeTarget === account.id ? (
                        <>
                          <button
                            type="button"
                            disabled={revokingId === account.id}
                            onClick={() => void handleRevokeAccount(account.id)}
                            className="rounded-full bg-danger text-danger-ink px-3 py-1 text-[12px] font-medium disabled:opacity-50"
                          >
                            {revokingId === account.id ? "吊销中…" : "确认吊销"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setRevokeTarget(null)}
                            className="rounded-full border border-hairline px-3 py-1 text-[12px] text-ink-secondary hover:text-ink"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setRevokeTarget(account.id)}
                          className="inline-flex items-center gap-1 rounded-full border border-danger/40 text-danger px-3 py-1 text-[12px] font-medium hover:bg-danger/10"
                        >
                          <Link2Off className="w-3.5 h-3.5" aria-hidden="true" />
                          吊销连接
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: API Keys */}
      {overview && tab === "apikeys" && (
        <ComposioApiKeysPanel
          overview={overview}
          onSaveKey={handleSaveKey}
          onRemoveKey={handleRemoveKey}
        />
      )}

      {/* Tab 4: Auth Configs */}
      {overview && tab === "authconfigs" && (
        <ComposioAuthConfigsPanel
          authConfigs={overview.authConfigs}
          configured={overview.configured}
          onEnableToolRouter={handleEnableToolRouter}
        />
      )}

      {/* Tab 5: Webhooks */}
      {overview && tab === "webhooks" && (
        <ComposioWebhooksPanel
          settings={overview.settings}
          brokerUrl={overview.brokerUrl}
          onSaveSettings={handleSaveSettings}
        />
      )}

      {/* Tab 6: White Labeling */}
      {overview && tab === "whitelabel" && (
        <ComposioWhiteLabelPanel
          settings={overview.settings}
          onSaveSettings={handleSaveSettings}
        />
      )}

      {/* Tab 7: General & IP Whitelisting */}
      {overview && tab === "general" && (
        <ComposioGeneralSecurityPanel
          settings={overview.settings}
          auditEntries={overview.auditEntries}
          onSaveSettings={handleSaveSettings}
        />
      )}
    </div>
  );
}
