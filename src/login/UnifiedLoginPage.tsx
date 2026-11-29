import { useEffect, useState } from "react";
import { KeyRound, ShieldCheck, UserPlus } from "lucide-react";

interface UnifiedAuthMe {
  authenticated: boolean;
  kind?: "customer" | "admin";
  redirectTo?: "/" | "/admin";
}

interface UnifiedAuthConfig {
  selfRegistrationEnabled: boolean;
}

interface UnifiedLoginResponse {
  kind: "customer" | "admin";
  redirectTo: "/" | "/admin";
  error?: string;
  message?: string;
}

/**
 * Unified username + password login entry (`/login`) for both customers and ops admins.
 * Displays a self-registration tab only when enabled by an admin in `/admin`.
 */
export function UnifiedLoginPage() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [selfRegistrationEnabled, setSelfRegistrationEnabled] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([
      fetch("/api/auth/me", { credentials: "include" })
        .then(async (res) => (res.ok ? ((await res.json()) as UnifiedAuthMe) : null))
        .catch(() => null),
      fetch("/api/auth/config", { credentials: "include" })
        .then(async (res) => (res.ok ? ((await res.json()) as UnifiedAuthConfig) : null))
        .catch(() => null),
    ])
      .then(([me, cfg]) => {
        if (cfg) {
          setSelfRegistrationEnabled(Boolean(cfg.selfRegistrationEnabled));
        }
        if (me?.authenticated && me.redirectTo) {
          window.location.replace(me.redirectTo);
        }
      })
      .finally(() => setChecking(false));
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === "register") {
      if (password.length < 6) {
        setError("密码长度至少 6 位");
        return;
      }
      if (password !== confirmPassword) {
        setError("两次输入的密码不一致");
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const payload =
        mode === "register"
          ? {
              username: username.trim(),
              password,
              displayName: displayName.trim() || undefined,
              cookie: true,
            }
          : {
              username: username.trim(),
              password,
              cookie: true,
            };

      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as UnifiedLoginResponse;
      if (!res.ok) {
        throw new Error(data.message || data.error || (mode === "register" ? `注册失败 (${res.status})` : `登录失败 (${res.status})`));
      }
      window.location.replace(data.redirectTo);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : mode === "register"
            ? "注册失败，请检查输入信息"
            : "登录失败，请检查用户名和密码",
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="h-full overflow-y-auto bg-app text-ink flex items-center justify-center p-6">
        <span className="text-[13px] text-ink-secondary">正在检查登录状态…</span>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-app text-ink flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-xl border border-hairline bg-card p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent text-accent-ink">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-ink">OpenMausBot 统一登录</h1>
            <p className="text-[12px] text-ink-secondary">
              {mode === "register" ? "注册后将自动开通个人租户并进入工作区" : "登录后将按账号角色自动进入客户门户或管理后台"}
            </p>
          </div>
        </div>

        {selfRegistrationEnabled && (
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-hairline bg-inset p-1">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError(null);
              }}
              className={
                mode === "login"
                  ? "rounded-md bg-card py-1.5 text-[13px] font-medium text-ink shadow-xs"
                  : "rounded-md py-1.5 text-[13px] text-ink-secondary hover:text-ink"
              }
            >
              登录
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError(null);
              }}
              className={
                mode === "register"
                  ? "rounded-md bg-card py-1.5 text-[13px] font-medium text-ink shadow-xs"
                  : "rounded-md py-1.5 text-[13px] text-ink-secondary hover:text-ink"
              }
            >
              注册账号
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-[13px] text-danger"
          >
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-ink-secondary">用户名</span>
            <input
              type="text"
              autoComplete="username"
              required
              minLength={mode === "register" ? 2 : 1}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={mode === "register" ? "2-48 位字母、数字或 . _ -" : "请输入账号名"}
              className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 focus:ring-focus"
            />
          </label>

          {mode === "register" && (
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-ink-secondary">显示名（可选）</span>
              <input
                type="text"
                autoComplete="name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例如 张三"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </label>
          )}

          <label className="block space-y-1.5">
            <span className="text-[12px] font-medium text-ink-secondary">
              {mode === "register" ? "密码（至少 6 位）" : "密码"}
            </span>
            <input
              type="password"
              autoComplete={mode === "register" ? "new-password" : "current-password"}
              required
              minLength={mode === "register" ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="请输入密码"
              className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 focus:ring-focus"
            />
          </label>

          {mode === "register" && (
            <label className="block space-y-1.5">
              <span className="text-[12px] font-medium text-ink-secondary">确认密码</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="请再次输入密码"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </label>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-full bg-ink px-4 py-2.5 text-[13px] font-medium text-app hover:opacity-90 disabled:opacity-50"
          >
            {mode === "register" ? (
              <UserPlus className="h-4 w-4" aria-hidden="true" />
            ) : (
              <KeyRound className="h-4 w-4" aria-hidden="true" />
            )}
            {submitting ? (mode === "register" ? "正在注册…" : "正在登录…") : mode === "register" ? "注册并进入" : "登录"}
          </button>
        </form>

        {!selfRegistrationEnabled && (
          <p className="mt-6 text-center text-[12px] text-ink-tertiary">
            账号由管理员在后台统一开通，不开放自助注册
          </p>
        )}
      </div>
    </div>
  );
}
