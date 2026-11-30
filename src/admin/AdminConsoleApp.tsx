import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Blocks,
  Cpu,
  FileClock,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Users,
  X,
} from "lucide-react";

import type { AdminLlmProviderView } from "../../shared/llm-proxy";
import type {
  AdminAccount,
  AdminOffboardResult,
  AdminSession,
  AdminTenantOverview,
  CoreSkillHashChangeRequest,
  PortalAuditEntry,
  PortalAuthSettings,
  PortalUserAccount,
} from "../../shared/portal";
import { useSearchInputGuard } from "@/lib/search-input-guard";
import { AdminComposioSection } from "./AdminComposioSection";
import { AdminLlmSection } from "./AdminLlmSection";
import { AdminUsersSection } from "./AdminUsersSection";

type AdminNavId = "tenants" | "users" | "llm" | "composio" | "approvals" | "audit";

async function adminApi<T>(path: string, init?: RequestInit): Promise<T> {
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

export function AdminConsoleApp() {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [checking, setChecking] = useState(true);
  const [activeNav, setActiveNav] = useState<AdminNavId>("tenants");
  const [refreshing, setRefreshing] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const [tenants, setTenants] = useState<AdminTenantOverview[]>([]);
  const [coreRequests, setCoreRequests] = useState<CoreSkillHashChangeRequest[]>([]);
  const [audit, setAudit] = useState<PortalAuditEntry[]>([]);
  const [accounts, setAccounts] = useState<AdminAccount[]>([]);
  const [portalUsers, setPortalUsers] = useState<PortalUserAccount[]>([]);
  const [authSettings, setAuthSettings] = useState<PortalAuthSettings>({
    selfRegistrationEnabled: false,
    updatedAt: 0,
    updatedBy: "system",
  });
  const [llmProviders, setLlmProviders] = useState<AdminLlmProviderView[]>([]);

  // Provision form
  const [newTenantId, setNewTenantId] = useState("");
  const [newOpenIds, setNewOpenIds] = useState("");

  // Secondary confirmation state for offboarding
  const [offboardTarget, setOffboardTarget] = useState<string | null>(null);
  const [lastOffboard, setLastOffboard] = useState<AdminOffboardResult | null>(null);

  // Audit search
  const [auditQuery, setAuditQuery] = useState("");
  const auditSearchGuard = useSearchInputGuard();

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [tRes, reqRes, audRes, accRes, usrRes, authSetRes, llmRes] = await Promise.all([
        adminApi<{ tenants: AdminTenantOverview[] }>("/api/admin/tenants"),
        adminApi<{ requests: CoreSkillHashChangeRequest[] }>("/api/admin/core-skills/requests"),
        adminApi<{ audit: PortalAuditEntry[] }>("/api/admin/audit?limit=100"),
        adminApi<{ accounts: AdminAccount[] }>("/api/admin/accounts"),
        adminApi<{ users: PortalUserAccount[] }>("/api/admin/users"),
        adminApi<{ settings: PortalAuthSettings }>("/api/admin/auth-settings"),
        adminApi<{ providers: AdminLlmProviderView[] }>("/api/admin/llm/providers"),
      ]);
      setTenants(tRes.tenants);
      setCoreRequests(reqRes.requests);
      setAudit(audRes.audit);
      setAccounts(accRes.accounts);
      setPortalUsers(usrRes.users);
      setAuthSettings(authSetRes.settings);
      setLlmProviders(llmRes.providers);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "加载管理后台数据失败");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void adminApi<{ session: AdminSession }>("/api/admin/auth/me")
      .then((res) => setSession(res.session))
      .catch(() => {
        setSession(null);
        window.location.replace("/login");
      })
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (session) void refreshAll();
  }, [session, refreshAll]);

  const handleLogout = async () => {
    await adminApi("/api/auth/logout", { method: "POST", body: "{}" }).catch(() => {});
    setSession(null);
    window.location.replace("/login");
  };

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorBanner(null);
    setStatusNote(null);
    const openIds = newOpenIds
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!newTenantId.trim() || openIds.length === 0) return;
    try {
      await adminApi("/api/admin/tenants/provision", {
        method: "POST",
        body: JSON.stringify({ tenantId: newTenantId.trim(), openIds }),
      });
      setNewTenantId("");
      setNewOpenIds("");
      setStatusNote("新租户与 microVM 已开通并记入审计");
      await refreshAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "开通租户失败");
    }
  };

  const handleConfirmOffboard = async (tenantId: string) => {
    setErrorBanner(null);
    setStatusNote(null);
    try {
      const result = await adminApi<AdminOffboardResult>(
        `/api/admin/tenants/${encodeURIComponent(tenantId)}/offboard`,
        { method: "POST", body: JSON.stringify({ confirm: true }) },
      );
      setOffboardTarget(null);
      setLastOffboard(result);
      setStatusNote(`租户 ${tenantId} 已完成先导出（SHA-256 ${result.exportBundle.sha256.slice(0, 12)}）再彻底删除`);
      await refreshAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "销户失败");
    }
  };

  const handleApproveCoreSkill = async (requestId: string) => {
    setErrorBanner(null);
    setStatusNote(null);
    try {
      const res = await adminApi<{ newHash: string }>(
        `/api/admin/core-skills/requests/${encodeURIComponent(requestId)}/approve`,
        { method: "POST", body: JSON.stringify({ confirm: true }) },
      );
      setStatusNote(`核心技能哈希已审批生效：${res.newHash.slice(0, 16)}…`);
      await refreshAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "审批核心技能变更失败");
    }
  };

  const handleRevokeAdmin = async (adminId: string) => {
    setErrorBanner(null);
    try {
      await adminApi(`/api/admin/accounts/${encodeURIComponent(adminId)}/revoke`, {
        method: "POST",
        body: "{}",
      });
      setStatusNote("管理员账号已吊销");
      await refreshAll();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "吊销失败");
    }
  };

  const pendingApprovalsCount = useMemo(
    () => coreRequests.filter((req) => req.status === "pending").length,
    [coreRequests],
  );

  const runningVmCount = useMemo(
    () => tenants.filter((item) => item.vm && item.vm.state.toLowerCase() === "running").length,
    [tenants],
  );

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    if (!q) return audit;
    return audit.filter(
      (entry) =>
        entry.tenantId.toLowerCase().includes(q) ||
        entry.action.toLowerCase().includes(q) ||
        entry.actorId.toLowerCase().includes(q) ||
        entry.reason.toLowerCase().includes(q),
    );
  }, [audit, auditQuery]);

  const notify = useCallback((msg: string) => {
    setErrorBanner(null);
    setStatusNote(msg);
  }, []);

  const reportError = useCallback((msg: string) => {
    setStatusNote(null);
    setErrorBanner(msg);
  }, []);

  if (checking) {
    return (
      <div className="h-full overflow-y-auto bg-app text-ink flex items-center justify-center p-6">
        <span className="text-[13px] text-ink-secondary">正在核验管理员会话…</span>
      </div>
    );
  }

  if (!session) {
    return (
      <div className="h-full overflow-y-auto bg-app text-ink flex items-center justify-center p-6">
        <span className="text-[13px] text-ink-secondary">正在跳转到统一登录页…</span>
      </div>
    );
  }

  const navGroups: Array<{
    title: string;
    items: Array<{ id: AdminNavId; label: string; icon: typeof Server; count?: number }>;
  }> = [
    {
      title: "租户与账号",
      items: [
        { id: "tenants", label: "租户与云桌面", icon: Server, count: tenants.length },
        { id: "users", label: "用户与登录", icon: Users, count: portalUsers.length },
      ],
    },
    {
      title: "平台集成与模型",
      items: [
        { id: "llm", label: "模型与计费", icon: Cpu, count: llmProviders.length },
        { id: "composio", label: "Composio 应用集成", icon: Blocks },
      ],
    },
    {
      title: "安全与审计",
      items: [
        { id: "approvals", label: "核心技能审批", icon: KeyRound, count: pendingApprovalsCount || undefined },
        { id: "audit", label: "全局审计日志", icon: FileClock },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((group) => group.items);

  return (
    <div className="h-full flex flex-col md:flex-row bg-app text-ink overflow-hidden">
      {/* Desktop Left Sidebar */}
      <aside className="hidden md:flex md:w-60 lg:w-64 shrink-0 flex-col border-r border-edge bg-panel">
        <div className="px-4 py-4 border-b border-hairline">
          <h1 className="text-[16px] font-semibold tracking-[-0.01em] text-ink">控制面管理后台</h1>
          <p className="mt-0.5 text-[11px] text-ink-tertiary">跨租户视图 · 不查看客户凭据</p>
        </div>

        <nav aria-label="后台管理导航" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {navGroups.map((group) => (
            <div key={group.title} className="space-y-1">
              <div className="px-2.5 pb-1 text-[11px] font-medium text-ink-tertiary">{group.title}</div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveNav(item.id)}
                    aria-current={active ? "page" : undefined}
                    className={
                      active
                        ? "w-full flex items-center justify-between gap-2 rounded-lg bg-raised px-2.5 py-2 text-[13px] font-medium text-ink"
                        : "w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[13px] font-medium text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
                    }
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.count !== undefined && (
                      <span className="rounded-full bg-inset px-2 py-0.5 text-[11px] tabular-nums text-ink-secondary">
                        {item.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="border-t border-hairline p-3 space-y-2.5">
          <div className="px-2 min-w-0">
            <div className="text-[13px] font-medium text-ink truncate">{session.displayName}</div>
            <div className="text-[11px] text-ink-tertiary truncate">{session.username}</div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void refreshAll()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-control px-2.5 py-1.5 text-[12px] font-medium text-ink-secondary hover:bg-ink/[0.06] hover:text-ink disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
              刷新
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-hairline bg-control px-2.5 py-1.5 text-[12px] font-medium text-ink-secondary hover:bg-ink/[0.06] hover:text-ink"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              退出
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Top Header & Nav */}
      <div className="md:hidden shrink-0 border-b border-edge bg-panel px-4 py-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-[16px] font-semibold text-ink truncate">控制面管理后台</h1>
            <p className="text-[11px] text-ink-tertiary truncate">{session.displayName}（{session.username}）</p>
          </div>
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-control px-3 py-1 text-[12px] font-medium text-ink-secondary hover:text-ink"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            退出
          </button>
        </div>
        <nav aria-label="后台管理导航" className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {allNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={
                  active
                    ? "inline-flex items-center gap-1.5 shrink-0 rounded-full bg-ink text-app px-3 py-1 text-[12px] font-medium"
                    : "inline-flex items-center gap-1.5 shrink-0 rounded-full border border-hairline bg-control px-3 py-1 text-[12px] font-medium text-ink-secondary"
                }
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Main Content Workspace */}
      <main className="flex-1 min-w-0 overflow-y-auto">
        <div className="p-4 md:p-7 pb-14 max-w-6xl mx-auto space-y-5">
          {errorBanner && (
            <div className="rounded-xl border border-danger/30 bg-danger/10 px-4 py-2.5 text-[13px] text-danger flex items-center justify-between gap-3">
              <span>{errorBanner}</span>
              <button
                type="button"
                aria-label="关闭错误提示"
                onClick={() => setErrorBanner(null)}
                className="shrink-0 opacity-75 hover:opacity-100"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
          {statusNote && (
            <div className="rounded-xl border border-success/30 bg-success/10 px-4 py-2.5 text-[13px] text-ink flex items-center justify-between gap-3">
              <span>{statusNote}</span>
              <button
                type="button"
                aria-label="关闭通知"
                onClick={() => setStatusNote(null)}
                className="shrink-0 text-ink-secondary hover:text-ink"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {activeNav === "tenants" && (
            <section className="space-y-5">
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">租户与云桌面状态</h2>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  按独立 microVM 隔离管理各租户云桌面、资源配额与生命周期。
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: "租户总数", value: tenants.length },
                  { label: "运行中 VM", value: runningVmCount },
                  { label: "已配模型商", value: llmProviders.length },
                  { label: "待审批技能", value: pendingApprovalsCount },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-hairline bg-card p-3.5 space-y-1">
                    <div className="text-[12px] text-ink-secondary">{stat.label}</div>
                    <div className="text-[22px] font-semibold tabular-nums text-ink">{stat.value}</div>
                  </div>
                ))}
              </div>

              <form onSubmit={(e) => void handleProvision(e)} className="rounded-xl border border-hairline bg-card p-4 flex flex-wrap gap-3 items-end">
                <label className="space-y-1 text-[12px] text-ink-secondary flex-1 min-w-40">
                  <span>新租户 ID</span>
                  <input
                    value={newTenantId}
                    onChange={(e) => setNewTenantId(e.target.value)}
                    placeholder="tenant_acme"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-secondary flex-1 min-w-52">
                  <span>绑定飞书 open_id（逗号分隔，首位为管理员）</span>
                  <input
                    value={newOpenIds}
                    onChange={(e) => setNewOpenIds(e.target.value)}
                    placeholder="ou_boss, ou_ops"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink font-mono"
                  />
                </label>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium"
                >
                  <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                  开通租户
                </button>
              </form>

              {tenants.length === 0 ? (
                <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-ink-tertiary">
                  当前暂无租户记录，可通过上方表单开通第一个租户与 microVM。
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {tenants.map((item) => (
                    <div key={item.tenantId} className="rounded-xl border border-hairline bg-card p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[14px] font-medium text-ink">{item.tenantId}</div>
                        <span className="rounded-full bg-inset px-2.5 py-0.5 text-[11px] text-ink-secondary">
                          {item.vm ? item.vm.state : "无 VM"}
                        </span>
                      </div>
                      {item.vm && (
                        <div className="text-[12px] text-ink-secondary tabular-nums">
                          节点 {item.vm.hostNodeId} · {item.vm.quota.vcpu} vCPU / {item.vm.quota.memoryGb} GB / {item.vm.quota.diskGb} GB
                        </div>
                      )}
                      <div className="text-[12px] text-ink-secondary tabular-nums">
                        本月 Token {item.tokenSpendMonth} · 业务 {item.businessSpendMonth} {item.currency} · 待审批 {item.pendingApprovalCount}
                      </div>
                      <div className="text-[12px] text-ink-tertiary">
                        凭据连接：{item.vaultConnections.length > 0 ? item.vaultConnections.map((v) => `${v.name}(正常)`).join(", ") : "无"}
                      </div>
                      <div className="pt-1 flex gap-2">
                        {offboardTarget === item.tenantId ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleConfirmOffboard(item.tenantId)}
                              className="rounded-full bg-danger text-danger-ink px-3 py-1 text-[12px] font-medium"
                            >
                              二次确认：先导出再彻底删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setOffboardTarget(null)}
                              className="rounded-full border border-hairline px-3 py-1 text-[12px]"
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setOffboardTarget(item.tenantId)}
                            className="inline-flex items-center gap-1 rounded-full border border-danger/40 text-danger px-3 py-1 text-[12px] font-medium hover:bg-danger/10"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            销户（导出并删除）
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {lastOffboard && (
                <div className="rounded-xl border border-hairline bg-panel p-4 text-[12px] text-ink-secondary font-mono">
                  最近销户回执：{lastOffboard.deletionReceipt.receiptId} · 租户 {lastOffboard.tenantId} · 导出 SHA-256{" "}
                  {lastOffboard.exportBundle.sha256}
                </div>
              )}
            </section>
          )}

          {activeNav === "users" && (
            <AdminUsersSection
              users={portalUsers}
              adminAccounts={accounts}
              currentAdmin={session}
              authSettings={authSettings}
              auditEntries={audit}
              onRefresh={refreshAll}
              onRevokeAdmin={handleRevokeAdmin}
              onNotify={notify}
              onError={reportError}
            />
          )}

          {activeNav === "llm" && (
            <AdminLlmSection
              providers={llmProviders}
              tenantIds={tenants.map((t) => t.tenantId)}
              onRefresh={refreshAll}
              onNotify={notify}
              onError={reportError}
            />
          )}

          {activeNav === "composio" && (
            <AdminComposioSection onNotify={notify} onError={reportError} />
          )}

          {activeNav === "approvals" && (
            <section className="space-y-4">
              <div>
                <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">核心技能哈希变更审批</h2>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  审核各租户提交的核心技能哈希变更申请，审批通过后立即生效并记入全局审计。
                </p>
              </div>
              {coreRequests.map((req) => (
                <div key={req.id} className="rounded-xl border border-hairline bg-card p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="text-[14px] font-medium text-ink">
                      {req.tenantId} / {req.skillName}（{req.status}）
                    </div>
                    <div className="text-[12px] text-ink-secondary">原因：{req.reason} · 申请人：{req.requestedBy}</div>
                    <div className="text-[11px] font-mono text-ink-tertiary truncate">原哈希：{req.previousHash}</div>
                  </div>
                  {req.status === "pending" && (
                    <button
                      type="button"
                      onClick={() => void handleApproveCoreSkill(req.id)}
                      className="rounded-full bg-ink text-app px-3.5 py-1.5 text-[12px] font-medium"
                    >
                      二次确认并批准更新哈希
                    </button>
                  )}
                </div>
              ))}
              {coreRequests.length === 0 && (
                <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-ink-tertiary">
                  暂无核心技能哈希变更申请。
                </div>
              )}
            </section>
          )}

          {activeNav === "audit" && (
            <section className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">全局审计日志</h2>
                  <p className="mt-1 text-[13px] text-ink-secondary">
                    记录跨租户开通、销户、技能审批、账号及配置变更（最近 100 条）。
                  </p>
                </div>
                <label className="relative w-full sm:w-64">
                  <Search
                    className="w-3.5 h-3.5 text-ink-tertiary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    {...auditSearchGuard}
                    name="admin-audit-filter"
                    value={auditQuery}
                    onChange={(e) => setAuditQuery(e.target.value)}
                    placeholder="搜索租户、动作或操作人"
                    className="w-full rounded-lg border border-hairline bg-inset pl-8 pr-3 py-1.5 text-[13px] text-ink placeholder:text-ink-tertiary"
                  />
                </label>
              </div>
              {filteredAudit.length === 0 ? (
                <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-ink-tertiary">
                  {audit.length === 0 ? "暂无审计日志。" : "没有匹配的审计记录。"}
                </div>
              ) : (
                <div className="rounded-xl border border-hairline bg-card divide-y divide-hairline overflow-hidden">
                  {filteredAudit.map((entry) => (
                    <div key={entry.id} className="p-3.5 flex flex-wrap justify-between gap-2 text-[12px]">
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-ink font-medium">
                          <span className="font-mono text-ink-secondary">[{entry.tenantId}]</span> {entry.action}
                        </div>
                        <div className="text-ink-secondary">
                          操作人：{entry.actorId} · {entry.reason}
                        </div>
                      </div>
                      <span className="text-ink-tertiary tabular-nums shrink-0">{new Date(entry.at).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
