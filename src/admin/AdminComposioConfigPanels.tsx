import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  KeyRound,
  Loader2,
  Palette,
  Plus,
  Shield,
  Trash2,
  Webhook,
  X,
} from "lucide-react";

import type {
  AdminComposioAuthConfig,
  AdminComposioOverview,
  AdminComposioSettings,
} from "../../shared/admin-composio";
import { NO_AUTOFILL_PASSWORD_PROPS } from "@/lib/search-input-guard";

const WEBHOOK_EVENT_OPTIONS = [
  { id: "connection.active", label: "应用连接激活（connection.active）" },
  { id: "connection.expired", label: "应用授权过期（connection.expired）" },
  { id: "trigger.event", label: "应用触发器事件（trigger.event）" },
  { id: "tool.executed", label: "工具执行完成（tool.executed）" },
] as const;

export function ComposioApiKeysPanel({
  overview,
  onSaveKey,
  onRemoveKey,
}: {
  overview: AdminComposioOverview;
  onSaveKey: (apiKey: string) => Promise<void>;
  onRemoveKey: () => Promise<void>;
}) {
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKeyInput.trim()) return;
    setSaving(true);
    try {
      await onSaveKey(apiKeyInput.trim());
      setApiKeyInput("");
      setConfirmRemove(false);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await onRemoveKey();
      setConfirmRemove(false);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="rounded-xl border border-hairline bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
              平台 Composio 项目密钥（API Keys）
            </h3>
            <p className="mt-1 text-[12px] text-ink-secondary">
              管理员在此配置一次 `ak_…` 项目密钥，所有租户在各自 microVM 中直接点「连接」授权应用，无需接触密钥。
            </p>
          </div>
          {overview.keyLast4 && (
            <span className="rounded-full bg-success/15 px-2.5 py-0.5 text-[11px] font-mono text-ink shrink-0">
              已保存 ····{overview.keyLast4}
            </span>
          )}
        </div>

        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <label className="block space-y-1.5 text-[12px] text-ink-secondary">
            <span>{overview.keyLast4 ? "替换为新项目密钥" : "Composio 项目密钥"}</span>
            <input
              {...NO_AUTOFILL_PASSWORD_PROPS}
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="ak_…"
              spellCheck={false}
              className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] font-mono text-ink placeholder:text-ink-tertiary"
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <a
              href="https://dashboard.composio.dev/~/project/settings/api-keys"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[12px] text-accent-text hover:underline"
            >
              前往 Composio 官方获取 API Key
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>

            <div className="flex items-center gap-2">
              {overview.keyLast4 && !confirmRemove && (
                <button
                  type="button"
                  onClick={() => setConfirmRemove(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-danger/40 text-danger px-3.5 py-1.5 text-[12px] font-medium hover:bg-danger/10"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  移除密钥
                </button>
              )}
              {confirmRemove && (
                <>
                  <button
                    type="button"
                    disabled={removing}
                    onClick={() => void remove()}
                    className="rounded-full bg-danger text-danger-ink px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                  >
                    {removing ? "移除中…" : "确认移除"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemove(false)}
                    className="rounded-full border border-hairline px-3 py-1.5 text-[12px] text-ink-secondary"
                  >
                    取消
                  </button>
                </>
              )}
              <button
                type="submit"
                disabled={saving || !apiKeyInput.trim()}
                className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                {saving ? "验证并保存中…" : "验证并保存"}
              </button>
            </div>
          </div>
        </form>
      </div>

      <div className="rounded-xl border border-hairline bg-card p-5 space-y-2.5">
        <div className="text-[14px] font-semibold text-ink">当前项目会话与接入信息</div>
        <div className="grid gap-2.5 sm:grid-cols-2 text-[12px]">
          <div className="rounded-lg bg-inset p-3 space-y-0.5">
            <div className="text-ink-tertiary">运行模式</div>
            <div className="font-medium text-ink">
              {overview.mode === "managed" ? "平台托管 Broker" : overview.mode === "self-hosted" ? "自托管项目密钥" : "未配置"}
            </div>
          </div>
          <div className="rounded-lg bg-inset p-3 space-y-0.5">
            <div className="text-ink-tertiary">Broker 代理地址</div>
            <div className="font-mono text-ink truncate">{overview.brokerUrl || "未配置（直连模式）"}</div>
          </div>
          <div className="rounded-lg bg-inset p-3 space-y-0.5">
            <div className="text-ink-tertiary">项目默认 User ID</div>
            <div className="font-mono text-ink truncate">{overview.projectUserId || "尚未初始化"}</div>
          </div>
          <div className="rounded-lg bg-inset p-3 space-y-0.5">
            <div className="text-ink-tertiary">Tool Router Session ID</div>
            <div className="font-mono text-ink truncate">{overview.projectSessionId || "尚未初始化"}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ComposioAuthConfigsPanel({
  authConfigs,
  configured,
  onEnableToolRouter,
}: {
  authConfigs: AdminComposioAuthConfig[];
  configured: boolean;
  onEnableToolRouter: (id: string, toolkit: string) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);

  const enable = async (cfg: AdminComposioAuthConfig) => {
    setBusyId(cfg.id);
    try {
      await onEnableToolRouter(cfg.id, cfg.toolkit);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[15px] font-semibold text-ink">应用授权配置（Auth Configs）</h3>
          <p className="mt-0.5 text-[12px] text-ink-secondary">
            展示项目中已配置的自定义 OAuth 授权凭据与 Tool Router 路由状态；未单独配置的应用默认使用 Composio 托管 OAuth。
          </p>
        </div>
      </div>

      {!configured ? (
        <div className="rounded-xl border border-hairline bg-card p-8 text-center text-[13px] text-ink-tertiary">
          请先在「API 密钥」页配置平台 Composio 项目密钥，即可自动同步应用授权配置。
        </div>
      ) : authConfigs.length === 0 ? (
        <div className="rounded-xl border border-hairline bg-card p-8 text-center space-y-1.5">
          <div className="text-[13px] text-ink">当前项目未创建自定义 Auth Config</div>
          <div className="text-[12px] text-ink-tertiary">
            常规应用（Gmail、GitHub、Slack、Notion 等）会直接使用 Composio 官方托管 OAuth，无需额外配置。
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-hairline bg-card divide-y divide-hairline overflow-hidden">
          {authConfigs.map((cfg) => (
            <div key={cfg.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-medium text-ink">{cfg.toolkit}</span>
                  <span className="rounded-full bg-inset px-2 py-0.5 text-[11px] text-ink-secondary">{cfg.type}</span>
                  {cfg.toolRouterEnabled ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-ink">
                      <CheckCircle2 className="w-3 h-3 text-success" aria-hidden="true" />
                      Tool Router 已启用
                    </span>
                  ) : (
                    <span className="rounded-full bg-warning/15 px-2 py-0.5 text-[11px] font-medium text-ink">
                      未启用 Tool Router
                    </span>
                  )}
                </div>
                <div className="text-[12px] font-mono text-ink-tertiary truncate">ID：{cfg.id}</div>
              </div>

              {!cfg.toolRouterEnabled && (
                <button
                  type="button"
                  disabled={busyId === cfg.id}
                  onClick={() => void enable(cfg)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                >
                  {busyId === cfg.id && <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />}
                  启用 Tool Router
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ComposioWebhooksPanel({
  settings,
  brokerUrl,
  onSaveSettings,
}: {
  settings: AdminComposioSettings;
  brokerUrl: string | null;
  onSaveSettings: (patch: Partial<AdminComposioSettings>) => Promise<void>;
}) {
  const [webhookUrl, setWebhookUrl] = useState(settings.webhookUrl);
  const [events, setEvents] = useState<string[]>(settings.webhookEvents);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setWebhookUrl(settings.webhookUrl);
    setEvents(settings.webhookEvents);
  }, [settings.webhookUrl, settings.webhookEvents]);

  const toggleEvent = (id: string) => {
    setEvents((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({ webhookUrl: webhookUrl.trim(), webhookEvents: events });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 max-w-3xl">
      <form onSubmit={(e) => void submit(e)} className="rounded-xl border border-hairline bg-card p-5 space-y-4">
        <div>
          <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
            <Webhook className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            Webhooks 与事件回调
          </h3>
          <p className="mt-1 text-[12px] text-ink-secondary">
            接收外部应用触发器事件与连接状态变更通知，并由控制面按租户隔离分发到对应 microVM。
          </p>
        </div>

        <label className="block space-y-1.5 text-[12px] text-ink-secondary">
          <span>Webhook 回调地址（HTTPS）</span>
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder={brokerUrl ? `${brokerUrl}/v1/composio/webhook` : "https://your-domain.com/api/composio/webhook"}
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] font-mono text-ink placeholder:text-ink-tertiary"
          />
        </label>

        <div className="space-y-2">
          <div className="text-[12px] text-ink-secondary">订阅事件类型</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {WEBHOOK_EVENT_OPTIONS.map((opt) => (
              <label
                key={opt.id}
                className="flex items-center gap-2.5 rounded-lg border border-hairline bg-inset px-3 py-2 text-[12px] text-ink cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={events.includes(opt.id)}
                  onChange={() => toggleEvent(opt.id)}
                  className="accent-accent"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            保存 Webhook 配置
          </button>
        </div>
      </form>
    </div>
  );
}

export function ComposioWhiteLabelPanel({
  settings,
  onSaveSettings,
}: {
  settings: AdminComposioSettings;
  onSaveSettings: (patch: Partial<AdminComposioSettings>) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(settings.whiteLabel.enabled);
  const [brandName, setBrandName] = useState(settings.whiteLabel.brandName);
  const [logoUrl, setLogoUrl] = useState(settings.whiteLabel.logoUrl);
  const [customDomain, setCustomDomain] = useState(settings.whiteLabel.customDomain);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(settings.whiteLabel.enabled);
    setBrandName(settings.whiteLabel.brandName);
    setLogoUrl(settings.whiteLabel.logoUrl);
    setCustomDomain(settings.whiteLabel.customDomain);
  }, [settings.whiteLabel]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({
        whiteLabel: {
          enabled,
          brandName: brandName.trim(),
          logoUrl: logoUrl.trim(),
          customDomain: customDomain.trim(),
        },
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <form onSubmit={(e) => void submit(e)} className="lg:col-span-3 rounded-xl border border-hairline bg-card p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
              <Palette className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
              白标定制（White Labeling）
            </h3>
            <p className="mt-1 text-[12px] text-ink-secondary">
              自定义 OAuth 授权跳转页展示的品牌名称、Logo 与授权域名，对终端租户隐藏底层 Composio 标识。
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-[12px] text-ink cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="accent-accent"
            />
            启用白标
          </label>
        </div>

        <label className="block space-y-1.5 text-[12px] text-ink-secondary">
          <span>品牌名称</span>
          <input
            value={brandName}
            onChange={(e) => setBrandName(e.target.value)}
            placeholder="例如：My Personal Agent"
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
          />
        </label>

        <label className="block space-y-1.5 text-[12px] text-ink-secondary">
          <span>品牌 Logo URL（HTTPS）</span>
          <input
            type="url"
            value={logoUrl}
            onChange={(e) => setLogoUrl(e.target.value)}
            placeholder="https://cdn.your-domain.com/logo.png"
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] font-mono text-ink"
          />
        </label>

        <label className="block space-y-1.5 text-[12px] text-ink-secondary">
          <span>自定义授权域名（CNAME）</span>
          <input
            value={customDomain}
            onChange={(e) => setCustomDomain(e.target.value)}
            placeholder="connect.your-domain.com"
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] font-mono text-ink"
          />
        </label>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            保存白标配置
          </button>
        </div>
      </form>

      {/* Live Preview Card */}
      <div className="lg:col-span-2 rounded-xl border border-hairline bg-panel p-5 space-y-3">
        <div className="text-[12px] font-medium text-ink-secondary">租户 OAuth 授权页预览</div>
        <div className="rounded-xl border border-hairline bg-card p-5 space-y-4">
          <div className="flex items-center gap-3">
            {logoUrl ? (
              <img src={logoUrl} alt={brandName || "Brand"} className="w-9 h-9 rounded-lg object-cover border border-hairline" />
            ) : (
              <div className="w-9 h-9 rounded-lg bg-inset flex items-center justify-center text-ink-secondary">
                <Globe className="w-4 h-4" aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-ink truncate">
                {brandName || "默认平台名称"}
              </div>
              <div className="text-[11px] font-mono text-ink-tertiary truncate">
                {customDomain || "connect.composio.dev"}
              </div>
            </div>
          </div>
          <div className="text-[12px] text-ink-secondary leading-5">
            「{brandName || "你的平台"}」请求连接你的外部应用账号，授权凭据仅归当前租户独立使用。
          </div>
          <div className="rounded-full bg-ink text-app text-center py-1.5 text-[12px] font-medium">
            同意并继续授权
          </div>
        </div>
      </div>
    </div>
  );
}

export function ComposioGeneralSecurityPanel({
  settings,
  auditEntries,
  onSaveSettings,
}: {
  settings: AdminComposioSettings;
  auditEntries: AdminComposioOverview["auditEntries"];
  onSaveSettings: (patch: Partial<AdminComposioSettings>) => Promise<void>;
}) {
  const [workspaceName, setWorkspaceName] = useState(settings.workspaceName);
  const [ipList, setIpList] = useState<string[]>(settings.ipWhitelist);
  const [newIp, setNewIp] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setWorkspaceName(settings.workspaceName);
    setIpList(settings.ipWhitelist);
  }, [settings.workspaceName, settings.ipWhitelist]);

  const addIp = () => {
    const trimmed = newIp.trim();
    if (!trimmed || ipList.includes(trimmed)) return;
    setIpList((prev) => [...prev, trimmed]);
    setNewIp("");
  };

  const removeIp = (ip: string) => {
    setIpList((prev) => prev.filter((item) => item !== ip));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({ workspaceName: workspaceName.trim() || "默认平台工作区", ipWhitelist: ipList });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <form onSubmit={(e) => void submit(e)} className="rounded-xl border border-hairline bg-card p-5 space-y-4">
        <div>
          <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
            <Shield className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            常规设置与 IP 白名单（IP Whitelisting）
          </h3>
          <p className="mt-1 text-[12px] text-ink-secondary">
            配置工作区名称与允许调用 Composio API 的可信出口 IP / CIDR 网段。
          </p>
        </div>

        <label className="block space-y-1.5 text-[12px] text-ink-secondary">
          <span>工作区名称</span>
          <input
            value={workspaceName}
            onChange={(e) => setWorkspaceName(e.target.value)}
            placeholder="例如：生产集群工作区"
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
          />
        </label>

        <div className="space-y-2">
          <div className="text-[12px] text-ink-secondary">可信 IP / CIDR 白名单（留空表示不限制）</div>
          <div className="flex gap-2">
            <input
              value={newIp}
              onChange={(e) => setNewIp(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addIp();
                }
              }}
              placeholder="例如：203.0.113.10 或 10.0.0.0/24"
              className="flex-1 rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] font-mono text-ink placeholder:text-ink-tertiary"
            />
            <button
              type="button"
              onClick={addIp}
              className="inline-flex items-center gap-1 rounded-lg border border-hairline bg-control px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-ink/[0.06]"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              添加 IP
            </button>
          </div>
          {ipList.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {ipList.map((ip) => (
                <span
                  key={ip}
                  className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-inset px-2.5 py-0.5 text-[12px] font-mono text-ink"
                >
                  {ip}
                  <button
                    type="button"
                    aria-label={`移除 ${ip}`}
                    onClick={() => removeIp(ip)}
                    className="text-ink-tertiary hover:text-ink"
                  >
                    <X className="w-3 h-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            保存设置
          </button>
        </div>
      </form>

      <div className="rounded-xl border border-hairline bg-card p-5 space-y-3">
        <div className="text-[14px] font-semibold text-ink">Composio 相关审计日志</div>
        {auditEntries.length === 0 ? (
          <div className="text-[12px] text-ink-tertiary py-4 text-center">暂无 Composio 操作记录。</div>
        ) : (
          <div className="divide-y divide-hairline">
            {auditEntries.map((entry) => (
              <div key={entry.id} className="py-2.5 flex flex-wrap justify-between gap-2 text-[12px]">
                <div>
                  <span className="font-medium text-ink">{entry.action}</span>
                  <span className="text-ink-secondary"> · {entry.actorId} · {entry.reason}</span>
                </div>
                <span className="text-ink-tertiary tabular-nums">{new Date(entry.at).toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
