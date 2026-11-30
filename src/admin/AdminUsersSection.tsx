import { useMemo, useState } from "react";
import { NO_AUTOFILL_PASSWORD_PROPS, useSearchInputGuard } from "@/lib/search-input-guard";
import {
  ArrowRight,
  CheckCircle2,
  KeyRound,
  LogOut,
  Power,
  Search,
  Shield,
  UserPlus,
  Users,
} from "lucide-react";

import type {
  AdminAccount,
  AdminSession,
  PortalAuditEntry,
  PortalAuthSettings,
  PortalRole,
  PortalUserAccount,
  UnifiedAccountRole,
} from "../../shared/portal";

interface AdminUsersSectionProps {
  users: PortalUserAccount[];
  adminAccounts: AdminAccount[];
  currentAdmin: AdminSession;
  authSettings: PortalAuthSettings;
  auditEntries: PortalAuditEntry[];
  onRefresh: () => Promise<void>;
  onRevokeAdmin: (adminId: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

const AUTH_AUDIT_ACTIONS = new Set([
  "admin_login",
  "unified_admin_login",
  "unified_customer_login",
  "portal_user_created",
  "portal_user_self_registered",
  "portal_user_password_changed",
  "portal_user_disabled",
  "portal_user_enabled",
  "portal_user_sessions_revoked",
  "portal_user_session_switched",
  "auth_settings_updated",
  "admin_account_created",
  "admin_account_revoked",
]);

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json", ...init?.headers },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw new Error(data.message || data.error || `请求失败 (${res.status})`);
  return data;
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return "暂无";
  return new Date(ts).toLocaleString();
}

/**
 * Dedicated admin view for all user account statuses, active login sessions,
 * backend account provisioning, and login / self-registration policy.
 */
export function AdminUsersSection({
  users,
  adminAccounts,
  currentAdmin,
  authSettings,
  auditEntries,
  onRefresh,
  onRevokeAdmin,
  onNotify,
  onError,
}: AdminUsersSectionProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UnifiedAccountRole>("customer");
  const [tenantId, setTenantId] = useState("");
  const [tenantRole, setTenantRole] = useState<PortalRole>("admin");
  const [legacyLocalAccount, setLegacyLocalAccount] = useState(false);
  const [autoSwitchSession, setAutoSwitchSession] = useState(false);

  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const searchGuard = useSearchInputGuard();
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");
  const [roleFilter, setRoleFilter] = useState<"all" | UnifiedAccountRole>("all");

  const summary = useMemo(() => {
    let active = 0;
    let disabled = 0;
    let onlineSessions = 0;
    for (const u of users) {
      if (u.disabledAt) disabled += 1;
      else active += 1;
      onlineSessions += u.activeSessionCount ?? 0;
    }
    return { total: users.length, active, disabled, onlineSessions };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === "active" && u.disabledAt) return false;
      if (statusFilter === "disabled" && !u.disabledAt) return false;
      if (roleFilter !== "all" && u.role !== roleFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        (u.tenantId ?? "").toLowerCase().includes(q)
      );
    });
  }, [users, searchQuery, statusFilter, roleFilter]);

  const authLogs = useMemo(
    () => auditEntries.filter((entry) => AUTH_AUDIT_ACTIONS.has(entry.action)).slice(0, 20),
    [auditEntries],
  );

  const handleToggleSelfRegistration = async (enabled: boolean) => {
    setSavingSettings(true);
    try {
      await api<{ settings: PortalAuthSettings }>("/api/admin/auth-settings", {
        method: "PUT",
        body: JSON.stringify({ selfRegistrationEnabled: enabled }),
      });
      onNotify(enabled ? "已开放统一登录页自助注册" : "已关闭自助注册，仅允许后台创建账号");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "更新注册策略失败");
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api<{
        user: PortalUserAccount;
        autoRedirectTo: "/" | null;
        switchedToCustomerSession: boolean;
      }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({
          username: username.trim(),
          password,
          displayName: displayName.trim() || undefined,
          role,
          tenantId: role === "customer" ? tenantId.trim() || undefined : undefined,
          tenantRole,
          legacyLocalAccount,
          autoSwitchSession: role === "customer" && autoSwitchSession,
        }),
      });
      setUsername("");
      setPassword("");
      setDisplayName("");
      setTenantId("");
      if (res.autoRedirectTo && res.switchedToCustomerSession) {
        window.location.assign(res.autoRedirectTo);
        return;
      }
      onNotify(`账号 ${res.user.username} 已创建（密码已哈希存库）`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "创建账号失败");
    }
  };

  const handleResetPassword = async (userId: string) => {
    setBusyUserId(userId);
    try {
      await api(`/api/admin/users/${encodeURIComponent(userId)}/password`, {
        method: "PATCH",
        body: JSON.stringify({ password: resetPassword }),
      });
      setResetTarget(null);
      setResetPassword("");
      onNotify("密码已更新");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleDisable = async (userId: string) => {
    setBusyUserId(userId);
    try {
      await api(`/api/admin/users/${encodeURIComponent(userId)}/disable`, {
        method: "POST",
        body: "{}",
      });
      onNotify("账号已停用，其活跃会话已立即失效");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "停用失败");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleEnable = async (userId: string) => {
    setBusyUserId(userId);
    try {
      await api(`/api/admin/users/${encodeURIComponent(userId)}/enable`, {
        method: "POST",
        body: "{}",
      });
      onNotify("账号已重新启用");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "启用失败");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRevokeSessions = async (userId: string) => {
    setBusyUserId(userId);
    try {
      await api(`/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, {
        method: "POST",
        body: "{}",
      });
      onNotify("已强制下线该账号的全部活跃会话");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "强制下线失败");
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSwitchSession = async (userId: string) => {
    setBusyUserId(userId);
    try {
      const res = await api<{ redirectTo: "/" }>(`/api/admin/users/${encodeURIComponent(userId)}/switch-session`, {
        method: "POST",
        body: "{}",
      });
      window.location.assign(res.redirectTo);
    } catch (err) {
      onError(err instanceof Error ? err.message : "切换会话失败");
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Summary metrics */}
      <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
        <div className="rounded-xl border border-hairline bg-card p-4">
          <div className="text-[12px] text-ink-tertiary">用户总账号</div>
          <div className="mt-1 text-[20px] font-semibold text-ink tabular-nums">{summary.total}</div>
        </div>
        <div className="rounded-xl border border-hairline bg-card p-4">
          <div className="text-[12px] text-ink-tertiary">正常可用</div>
          <div className="mt-1 text-[20px] font-semibold text-ink tabular-nums">{summary.active}</div>
        </div>
        <div className="rounded-xl border border-hairline bg-card p-4">
          <div className="text-[12px] text-ink-tertiary">已停用</div>
          <div className="mt-1 text-[20px] font-semibold text-ink tabular-nums">{summary.disabled}</div>
        </div>
        <div className="rounded-xl border border-hairline bg-card p-4">
          <div className="text-[12px] text-ink-tertiary">当前活跃会话</div>
          <div className="mt-1 text-[20px] font-semibold text-ink tabular-nums">{summary.onlineSessions}</div>
        </div>
      </div>

      {/* Login & Registration Policy */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold">登录与注册策略</h2>
        </div>

        <div className="rounded-xl border border-hairline bg-card p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="text-[14px] font-medium text-ink">开放自助注册</span>
              <span
                className={
                  authSettings.selfRegistrationEnabled
                    ? "rounded-full bg-success/15 text-success px-2.5 py-0.5 text-[11px] font-medium"
                    : "rounded-full bg-inset text-ink-secondary px-2.5 py-0.5 text-[11px]"
                }
              >
                {authSettings.selfRegistrationEnabled ? "已开放" : "已关闭"}
              </span>
            </div>
            <p className="text-[12px] text-ink-secondary">
              {authSettings.selfRegistrationEnabled
                ? "访客可在统一登录页（/login）自助注册客户账号并自动开通个人租户。"
                : "仅允许管理员在此后台创建账号，外部调用自助注册接口将返回 403。"}
            </p>
            {authSettings.updatedAt > 0 && (
              <p className="text-[12px] text-ink-tertiary tabular-nums">
                最近更新：{authSettings.updatedBy} · {formatTime(authSettings.updatedAt)}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/login"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-control px-3.5 py-1.5 text-[13px] font-medium text-ink hover:bg-ink/[0.06]"
            >
              打开登录页
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleToggleSelfRegistration(!authSettings.selfRegistrationEnabled)}
              className={
                authSettings.selfRegistrationEnabled
                  ? "inline-flex items-center gap-1.5 rounded-full border border-danger/40 text-danger px-3.5 py-1.5 text-[13px] font-medium hover:bg-danger/10 disabled:opacity-50"
                  : "inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-3.5 py-1.5 text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
              }
            >
              {authSettings.selfRegistrationEnabled ? "关闭自助注册" : "开启自助注册"}
            </button>
          </div>
        </div>
      </section>

      {/* Register / Provision New Account */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold">后台注册 / 创建账号</h2>
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="rounded-xl border border-hairline bg-card p-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>用户名</span>
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如 tanghaonan"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>初始密码（至少 6 位）</span>
              <input
                {...NO_AUTOFILL_PASSWORD_PROPS}
                required
                minLength={6}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="仅存 scrypt 哈希"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>显示名（可选）</span>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如 唐浩南"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>角色</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as UnifiedAccountRole)}
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              >
                <option value="customer">客户账号（登录进工作区）</option>
                <option value="ops_admin">管理员账号（登录进 /admin）</option>
              </select>
            </label>

            {role === "customer" && (
              <>
                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>所属租户 ID（留空自动生成）</span>
                  <input
                    value={tenantId}
                    onChange={(e) => setTenantId(e.target.value)}
                    placeholder="tenant_tanghaonan"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                  />
                </label>

                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>租户内权限</span>
                  <select
                    value={tenantRole}
                    onChange={(e) => setTenantRole(e.target.value as PortalRole)}
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                  >
                    <option value="admin">租户管理员</option>
                    <option value="member">普通成员</option>
                  </select>
                </label>
              </>
            )}
          </div>

          {role === "customer" && (
            <div className="flex flex-wrap gap-4 text-[12px] text-ink-secondary">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={legacyLocalAccount}
                  onChange={(e) => setLegacyLocalAccount(e.target.checked)}
                />
                老账号测试模式（不绑手机号）
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={autoSwitchSession}
                  onChange={(e) => setAutoSwitchSession(e.target.checked)}
                />
                建完直接切换并进入该账号工作区
              </label>
            </div>
          )}

          <button
            type="submit"
            className="rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium hover:opacity-90"
          >
            创建账号
          </button>
        </form>
      </section>

      {/* All User Account Status List */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            <h2 className="text-[17px] font-semibold">所有用户账号状态</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative">
              <Search
                className="w-3.5 h-3.5 text-ink-tertiary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                {...searchGuard}
                name="admin-users-filter"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索用户名、显示名或租户"
                className="rounded-lg border border-hairline bg-inset pl-8 pr-3 py-1.5 text-[13px] text-ink w-56"
              />
            </label>

            <select
              aria-label="按账号状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "disabled")}
              className="rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
            >
              <option value="all">全部状态</option>
              <option value="active">正常</option>
              <option value="disabled">已停用</option>
            </select>

            <select
              aria-label="按角色筛选"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as "all" | UnifiedAccountRole)}
              className="rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
            >
              <option value="all">全部角色</option>
              <option value="customer">客户账号</option>
              <option value="ops_admin">管理员账号</option>
            </select>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {filteredUsers.map((u) => {
            const isDisabled = Boolean(u.disabledAt);
            const activeSessions = u.activeSessionCount ?? 0;
            const isBusy = busyUserId === u.id;
            return (
              <div key={u.id} className="rounded-xl border border-hairline bg-card p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-ink truncate">
                      {u.displayName}（{u.username}）
                    </div>
                    <div className="text-[12px] text-ink-secondary">
                      {u.role === "ops_admin"
                        ? "控制面管理员"
                        : `客户 · 租户 ${u.tenantId ?? "-"} · ${u.tenantRole === "admin" ? "租户管理员" : "普通成员"}`}
                      {u.legacyLocalAccount ? " · 老账号测试" : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={
                        isDisabled
                          ? "rounded-full bg-danger/15 text-danger px-2.5 py-0.5 text-[11px] font-medium"
                          : "rounded-full bg-success/15 text-success px-2.5 py-0.5 text-[11px] font-medium"
                      }
                    >
                      {isDisabled ? "已停用" : "正常"}
                    </span>
                    <span
                      className={
                        activeSessions > 0
                          ? "rounded-full bg-accent/15 text-accent-text px-2.5 py-0.5 text-[11px] tabular-nums"
                          : "rounded-full bg-inset text-ink-tertiary px-2.5 py-0.5 text-[11px]"
                      }
                    >
                      {activeSessions > 0 ? `在线 · ${activeSessions}` : "离线"}
                    </span>
                  </div>
                </div>

                <div className="text-[12px] text-ink-tertiary space-y-0.5 tabular-nums">
                  <div>最近登录：{formatTime(u.lastLoginAt)}</div>
                  <div>创建时间：{formatTime(u.createdAt)}</div>
                  {u.disabledAt && <div>停用时间：{formatTime(u.disabledAt)}</div>}
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setResetTarget(resetTarget === u.id ? null : u.id)}
                    className="rounded-full border border-hairline bg-control px-3 py-1 text-[12px] text-ink hover:bg-ink/[0.06] disabled:opacity-50"
                  >
                    改密码
                  </button>

                  {!isDisabled && activeSessions > 0 && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleRevokeSessions(u.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-hairline bg-control px-3 py-1 text-[12px] text-ink hover:bg-ink/[0.06] disabled:opacity-50"
                    >
                      <LogOut className="w-3 h-3" aria-hidden="true" />
                      强制下线
                    </button>
                  )}

                  {!isDisabled && u.role === "customer" && u.tenantId && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleSwitchSession(u.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-hairline bg-control px-3 py-1 text-[12px] text-ink hover:bg-ink/[0.06] disabled:opacity-50"
                    >
                      <ArrowRight className="w-3 h-3" aria-hidden="true" />
                      切换进入
                    </button>
                  )}

                  {isDisabled ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleEnable(u.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-success/40 text-success px-3 py-1 text-[12px] font-medium hover:bg-success/10 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                      重新启用
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDisable(u.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-danger/40 text-danger px-3 py-1 text-[12px] font-medium hover:bg-danger/10 disabled:opacity-50"
                    >
                      <Power className="w-3 h-3" aria-hidden="true" />
                      停用
                    </button>
                  )}
                </div>

                {resetTarget === u.id && (
                  <div className="flex gap-2 pt-1">
                    <input
                      {...NO_AUTOFILL_PASSWORD_PROPS}
                      type="password"
                      minLength={6}
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      placeholder="输入新密码（至少 6 位）"
                      className="flex-1 rounded-lg border border-hairline bg-inset px-2.5 py-1 text-[12px] text-ink"
                    />
                    <button
                      type="button"
                      disabled={isBusy || resetPassword.length < 6}
                      onClick={() => void handleResetPassword(u.id)}
                      className="rounded-full bg-ink text-app px-3 py-1 text-[12px] font-medium disabled:opacity-50"
                    >
                      确认
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {filteredUsers.length === 0 && (
          <div className="rounded-xl border border-hairline bg-card p-4 text-[13px] text-ink-tertiary">
            {users.length === 0 ? "暂无统一登录账号，可在上方创建或开启自助注册。" : "没有符合筛选条件的账号。"}
          </div>
        )}
      </section>

      {/* Bootstrap / Control-Plane Admin Accounts */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Shield className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h2 className="text-[17px] font-semibold">系统管理员账号</h2>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {adminAccounts.map((acc) => (
            <div key={acc.id} className="rounded-xl border border-hairline bg-card p-3.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-ink truncate">
                  {acc.displayName}（{acc.username}）
                </div>
                <div className="text-[12px] text-ink-tertiary">
                  {acc.revokedAt ? "已吊销" : "有效"} · 创建于 {formatTime(acc.createdAt)}
                </div>
              </div>
              {!acc.revokedAt && acc.id !== currentAdmin.adminId && (
                <button
                  type="button"
                  onClick={() => void onRevokeAdmin(acc.id)}
                  className="rounded-full border border-danger/40 text-danger px-3 py-1 text-[12px] hover:bg-danger/10"
                >
                  吊销
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Recent Login & Account Audit */}
      <section className="space-y-2.5">
        <h2 className="text-[17px] font-semibold">登录与账号变动记录</h2>
        {authLogs.map((entry) => (
          <div
            key={entry.id}
            className="rounded-xl border border-hairline bg-card p-3 flex flex-wrap justify-between gap-2 text-[12px]"
          >
            <span className="text-ink">
              [{entry.tenantId}] {entry.action} · {entry.actorId} · {entry.reason}
            </span>
            <span className="text-ink-tertiary tabular-nums">{formatTime(entry.at)}</span>
          </div>
        ))}
        {authLogs.length === 0 && (
          <div className="rounded-xl border border-hairline bg-card p-4 text-[13px] text-ink-tertiary">
            暂无登录与账号变动记录。
          </div>
        )}
      </section>
    </div>
  );
}
