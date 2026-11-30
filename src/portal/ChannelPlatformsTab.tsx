import { useCallback, useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ChevronDown, Link2, MessageSquare, QrCode, Radio, ShieldCheck, Trash2 } from "lucide-react";

import { notifyBotChannelsChanged } from "../lib/bot-channels";

import type { GatewayHealthSnapshot, WeixinIlinkQrSession } from "../../shared/gateway";
import type {
  ChannelBinding,
  ChannelChatType,
  ChannelPlatform,
  PortalBotSummary,
  TenantChannelAllowlist,
  UserIdentity,
  WeixinIdentity,
} from "../../shared/portal";

interface ChannelPlatformsTabProps {
  bots: PortalBotSummary[];
  botNames?: Record<string, string>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}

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

function shortId(id: string): string {
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/**
 * Messaging platforms panel: binds any tenant Bot to Personal WeChat (iLink QR) or Feishu (WebSocket).
 * Enterprise WeChat (WeCom) is intentionally omitted in this release.
 */
export function ChannelPlatformsTab({ bots, botNames, onNotify, onError }: ChannelPlatformsTabProps) {
  const [bindings, setBindings] = useState<ChannelBinding[]>([]);
  const [gatewayStatus, setGatewayStatus] = useState<GatewayHealthSnapshot | null>(null);
  const [weixinNote, setWeixinNote] = useState("个人微信以私聊为主（iLink 机器人一般不能进普通微信群，不承诺群聊回复）");
  const [feishuIds, setFeishuIds] = useState<UserIdentity[]>([]);
  const [weixinIds, setWeixinIds] = useState<WeixinIdentity[]>([]);
  const [feishuAllowlist, setFeishuAllowlist] = useState("");
  const [weixinAllowlist, setWeixinAllowlist] = useState("");

  // Binding selection & platform form
  const [botId, setBotId] = useState(bots[0]?.botId ?? "");
  const [platform, setPlatform] = useState<ChannelPlatform>("weixin");
  const [platformAppId, setPlatformAppId] = useState("");
  const [platformSecret, setPlatformSecret] = useState("");
  const [chatId, setChatId] = useState("");
  const [chatType, setChatType] = useState<ChannelChatType>("group");
  const [label, setLabel] = useState("");

  // Weixin iLink QR
  const [wxQr, setWxQr] = useState<WeixinIlinkQrSession | null>(null);
  const [startingQr, setStartingQr] = useState(false);

  // Identity linking inputs
  const [feishuOpenIdInput, setFeishuOpenIdInput] = useState("");
  const [weixinOpenIdInput, setWeixinOpenIdInput] = useState("");
  const [weixinIlinkInput, setWeixinIlinkInput] = useState("");

  const displayBotName = useCallback(
    (id: string) => {
      const name = botNames?.[id];
      return name ? name : id;
    },
    [botNames],
  );

  const loadAll = useCallback(async () => {
    try {
      const [bRes, idRes, fAllow, wAllow] = await Promise.all([
        api<{ bindings: ChannelBinding[]; gatewayStatus: GatewayHealthSnapshot | null; weixinNote: string }>(
          "/api/portal/channels/bindings",
        ),
        api<{ feishu: UserIdentity[]; weixin: WeixinIdentity[] }>("/api/portal/identities"),
        api<{ allowlist: TenantChannelAllowlist }>("/api/portal/channels/allowlist?platform=feishu"),
        api<{ allowlist: TenantChannelAllowlist }>("/api/portal/channels/allowlist?platform=weixin"),
      ]);
      setBindings(bRes.bindings);
      setGatewayStatus(bRes.gatewayStatus);
      if (bRes.weixinNote) setWeixinNote(bRes.weixinNote);
      setFeishuIds(idRes.feishu);
      setWeixinIds(idRes.weixin);
      setFeishuAllowlist(fAllow.allowlist.allowedSenderIds.join(", "));
      setWeixinAllowlist(wAllow.allowlist.allowedSenderIds.join(", "));
    } catch (err) {
      onError(err instanceof Error ? err.message : "加载消息平台配置失败");
    }
  }, [onError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!botId && bots[0]?.botId) setBotId(bots[0].botId);
  }, [botId, bots]);

  const handleBind = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api("/api/portal/channels/bindings", {
        method: "POST",
        body: JSON.stringify({
          botId: botId.trim(),
          platform,
          platformAppId: platformAppId.trim(),
          platformSecret: platformSecret.trim() || undefined,
          chatId: chatId.trim(),
          chatType: platform === "weixin" ? "p2p" : chatType,
          label: label.trim() || undefined,
        }),
      });
      setPlatformSecret("");
      setChatId("");
      setLabel("");
      onNotify("消息平台绑定已保存，常驻网关已热加载生效");
      await loadAll();
      notifyBotChannelsChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "绑定失败");
    }
  };

  const handleUnbind = async (id: string) => {
    try {
      await api(`/api/portal/channels/bindings/${encodeURIComponent(id)}`, { method: "DELETE" });
      onNotify("已解绑该会话，网关已热加载");
      await loadAll();
      notifyBotChannelsChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "解绑失败");
    }
  };

  const handleDeleteBinding = async (id: string) => {
    try {
      await api(`/api/portal/channels/bindings/${encodeURIComponent(id)}?purge=true`, { method: "DELETE" });
      onNotify("已删除该条绑定记录");
      await loadAll();
      notifyBotChannelsChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "删除记录失败");
    }
  };

  const handleRebindBot = async (bindingId: string, nextBotId: string) => {
    if (!nextBotId) return;
    try {
      await api(`/api/portal/channels/bindings/${encodeURIComponent(bindingId)}`, {
        method: "PATCH",
        body: JSON.stringify({ botId: nextBotId }),
      });
      onNotify(`已切换绑定至「${displayBotName(nextBotId)}」，常驻网关已热加载生效`);
      await loadAll();
      notifyBotChannelsChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "切换绑定 Bot 失败");
    }
  };

  const handleStartWeixinQr = async () => {
    if (!botId.trim()) {
      onError("请先选择一个要绑定的 Bot");
      return;
    }
    setStartingQr(true);
    try {
      const res = await api<{ qrSession: WeixinIlinkQrSession }>("/api/portal/channels/weixin/qr/start", {
        method: "POST",
        body: JSON.stringify({ botId: botId.trim() }),
      });
      setWxQr(res.qrSession);
      onNotify("已生成微信登录二维码，请用手机微信扫描并在手机上确认");
    } catch (err) {
      onError(err instanceof Error ? err.message : "获取微信 iLink 二维码失败");
    } finally {
      setStartingQr(false);
    }
  };

  useEffect(() => {
    if (!wxQr || (wxQr.status !== "pending" && wxQr.status !== "scanned")) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void api<{ qrSession: WeixinIlinkQrSession }>(
        `/api/portal/channels/weixin/qr/status?sessionId=${encodeURIComponent(wxQr.sessionId)}`,
      )
        .then((res) => {
          if (cancelled) return;
          setWxQr(res.qrSession);
          if (res.qrSession.status === "confirmed") {
            const boundName = res.qrSession.botId ? displayBotName(res.qrSession.botId) : "Bot";
            onNotify(
              res.qrSession.autoBound
                ? `微信绑定成功！已自动关联到「${boundName}」，现在可以直接在微信里私聊该机器人`
                : `微信扫码成功（${res.qrSession.ilinkAccountId ?? ""}）`,
            );
            void loadAll();
            notifyBotChannelsChanged();
          } else if (res.qrSession.status === "expired") {
            onError("微信登录二维码已过期，请重新生成");
          }
        })
        .catch(() => {
          // Transient poll errors retry on the next tick.
        });
    }, 2_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wxQr, loadAll, onNotify, onError, displayBotName]);

  const handleBindFeishuIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api("/api/portal/identities/feishu", {
        method: "POST",
        body: JSON.stringify({ feishuOpenId: feishuOpenIdInput.trim() }),
      });
      setFeishuOpenIdInput("");
      onNotify("飞书账号身份已绑定");
      await loadAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : "绑定飞书账号失败");
    }
  };

  const handleBindWeixinIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api("/api/portal/identities/weixin", {
        method: "POST",
        body: JSON.stringify({
          weixinOpenId: weixinOpenIdInput.trim(),
          ilinkAccountId: weixinIlinkInput.trim(),
        }),
      });
      setWeixinOpenIdInput("");
      setWeixinIlinkInput("");
      onNotify("个人微信 iLink 身份已绑定");
      await loadAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : "绑定微信身份失败");
    }
  };

  const handleSaveAllowlist = async (targetPlatform: ChannelPlatform) => {
    const raw = targetPlatform === "feishu" ? feishuAllowlist : weixinAllowlist;
    const ids = raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api("/api/portal/channels/allowlist", {
        method: "PUT",
        body: JSON.stringify({ platform: targetPlatform, allowedSenderIds: ids }),
      });
      onNotify(`${targetPlatform === "feishu" ? "飞书" : "个人微信"}白名单已保存（仅对本租户生效）`);
      await loadAll();
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存白名单失败");
    }
  };

  const activeBindings = bindings.filter((b) => b.status === "active");
  const allowlistCount =
    feishuAllowlist.split(/[,，\n]/).filter((s) => s.trim()).length +
    weixinAllowlist.split(/[,，\n]/).filter((s) => s.trim()).length;

  return (
    <div className="space-y-5">
      {/* Gateway Status */}
      <section className="rounded-xl border border-hairline bg-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Radio className="w-4 h-4 text-ink" aria-hidden="true" />
          <div>
            <div className="text-[14px] font-semibold">常驻消息网关</div>
            <div className="text-[12px] text-ink-secondary">
              {gatewayStatus?.running
                ? `在线 · 已转发 ${gatewayStatus.routedCount} 条 · 已拦截 ${gatewayStatus.rejectedCount} 条`
                : "离线"}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 text-[12px]">
          {(gatewayStatus?.adapters ?? [])
            .filter((a) => a.platform !== "wecom")
            .map((a) => (
              <span
                key={a.platform}
                title={a.note}
                className="rounded-full border border-hairline bg-panel px-3 py-1 text-ink-secondary"
              >
                {a.platform === "feishu" ? "飞书" : "个人微信"}：
                {a.state === "online" ? "在线" : a.state === "reconnecting" ? "重连中" : "离线"}
              </span>
            ))}
        </div>
      </section>

      {/* Connect a Bot */}
      <section className="rounded-xl border border-hairline bg-card p-4 space-y-4">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h2 className="text-[15px] font-semibold">将 Bot 接入消息平台</h2>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="space-y-1 text-[12px] text-ink-secondary">
            <span>选择 Bot</span>
            {bots.length > 0 ? (
              <select
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              >
                {bots.map((b) => {
                  const name = botNames?.[b.botId];
                  const optionText = name ? `${name} (${shortId(b.botId)})` : b.botId;
                  return (
                    <option key={b.botId} value={b.botId}>
                      {optionText}
                    </option>
                  );
                })}
              </select>
            ) : (
              <input
                value={botId}
                onChange={(e) => setBotId(e.target.value)}
                placeholder="暂无可用 Bot，可手动输入 Bot ID"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              />
            )}
          </label>

          <label className="space-y-1 text-[12px] text-ink-secondary">
            <span>消息平台</span>
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as ChannelPlatform)}
              className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
            >
              <option value="weixin">个人微信（扫码一键接入）</option>
              <option value="feishu">飞书（WebSocket 长连接）</option>
            </select>
          </label>
        </div>

        {platform === "weixin" ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-hairline bg-panel p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-medium text-ink">扫码即完成接入，无需手动填写参数</div>
                  <div className="text-[12px] text-ink-secondary">{weixinNote}</div>
                </div>
                <button
                  type="button"
                  disabled={startingQr}
                  onClick={() => void handleStartWeixinQr()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-accent text-accent-ink px-4 py-2 text-[13px] font-medium hover:opacity-90 disabled:opacity-50"
                >
                  <QrCode className="w-4 h-4" aria-hidden="true" />
                  {startingQr ? "正在生成…" : wxQr ? "重新生成二维码" : "生成微信登录二维码"}
                </button>
              </div>

              {wxQr && (
                <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-hairline">
                  <div className="rounded-lg bg-white p-2.5 border border-hairline shrink-0">
                    <QRCodeSVG value={wxQr.qrUrl} size={132} />
                  </div>
                  <div className="space-y-1.5 text-[13px] min-w-0">
                    <div className="font-medium text-ink">
                      {wxQr.status === "pending"
                        ? "请打开手机微信扫一扫"
                        : wxQr.status === "scanned"
                          ? "已扫码，请在手机微信上点击确认"
                          : wxQr.status === "confirmed"
                            ? "绑定成功！已自动启用微信长轮询"
                            : "二维码已过期，请点击右上角重新生成"}
                    </div>
                    {wxQr.status === "confirmed" && (
                      <div className="text-[12px] text-ink-secondary">
                        现在可以直接在微信里给刚登录的机器人发私聊消息，它会由「{displayBotName(wxQr.botId ?? botId)}」自动回复。
                      </div>
                    )}
                    {wxQr.ilinkAccountId && (
                      <div className="text-[12px] text-ink-tertiary break-all">
                        机器人账号：{wxQr.ilinkAccountId}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <details className="rounded-lg border border-hairline bg-panel/50 px-3.5 py-2.5 text-[12px]">
              <summary className="cursor-pointer select-none font-medium text-ink-secondary flex items-center gap-1.5">
                <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                高级：手动填写 iLink 凭据（一般无需操作）
              </summary>
              <form onSubmit={(e) => void handleBind(e)} className="grid gap-3 md:grid-cols-2 pt-3">
                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>iLink 账号 ID（xxx@im.bot）</span>
                  <input
                    required
                    autoComplete="off"
                    value={platformAppId}
                    onChange={(e) => setPlatformAppId(e.target.value)}
                    placeholder="bot_xxxx@im.bot"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>iLink Token（存入 Vault）</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={platformSecret}
                    onChange={(e) => setPlatformSecret(e.target.value)}
                    placeholder="仅写入 Vault，不回显"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>微信私聊 Chat ID</span>
                  <input
                    required
                    autoComplete="off"
                    value={chatId}
                    onChange={(e) => setChatId(e.target.value)}
                    placeholder="例如 o9cq80…@im.wechat 或 *"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
                  />
                </label>
                <label className="space-y-1 text-[12px] text-ink-secondary">
                  <span>备注名称（可选）</span>
                  <input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="例如 我的个人微信"
                    className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
                  />
                </label>
                <div className="md:col-span-2">
                  <button
                    type="submit"
                    className="rounded-full border border-hairline bg-control px-4 py-1.5 text-[12px] font-medium text-ink hover:bg-ink/[0.06]"
                  >
                    手动保存绑定
                  </button>
                </div>
              </form>
            </details>
          </div>
        ) : (
          <form onSubmit={(e) => void handleBind(e)} className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>飞书 App ID</span>
              <input
                required
                autoComplete="off"
                value={platformAppId}
                onChange={(e) => setPlatformAppId(e.target.value)}
                placeholder="cli_xxxx"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>飞书 App Secret（存入 Vault）</span>
              <input
                type="password"
                autoComplete="new-password"
                value={platformSecret}
                onChange={(e) => setPlatformSecret(e.target.value)}
                placeholder="仅写入控制面 Vault，不回显"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>飞书群 / 私聊 Chat ID</span>
              <input
                required
                autoComplete="off"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="oc_xxxx"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              />
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary">
              <span>会话类型</span>
              <select
                value={chatType}
                onChange={(e) => setChatType(e.target.value as ChannelChatType)}
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              >
                <option value="group">内部群聊（@ 机器人触发）</option>
                <option value="p2p">私聊</option>
              </select>
            </label>

            <label className="space-y-1 text-[12px] text-ink-secondary md:col-span-2">
              <span>备注名称（可选）</span>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="例如 研发内部群"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-2 text-[13px] text-ink"
              />
            </label>

            <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] text-ink-tertiary">
                提示：接入飞书后请在下方「身份绑定与白名单」中绑定你的飞书 open_id。
              </span>
              <button
                type="submit"
                className="rounded-full bg-accent text-accent-ink px-4 py-2 text-[13px] font-medium hover:opacity-90"
              >
                保存飞书绑定并连接
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Active Bindings List */}
      <section className="rounded-xl border border-hairline bg-card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h3 className="text-[15px] font-semibold">已绑定的频道（{activeBindings.length}）</h3>
        </div>
        {bindings.length === 0 ? (
          <p className="text-[13px] text-ink-tertiary">暂无频道绑定。使用上方微信扫码或飞书配置即可接入。</p>
        ) : (
          <div className="space-y-2">
            {bindings.map((b) => {
              const boundExists = bots.some((item) => item.botId === b.botId);
              const boundName = botNames?.[b.botId];
              return (
              <div
                key={b.id}
                className="rounded-lg border border-hairline bg-panel p-3 flex flex-wrap items-center justify-between gap-3 text-[13px]"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium text-ink flex flex-wrap items-center gap-2">
                    <span>{boundName ?? `未找到 Bot (${shortId(b.botId)})`}</span>
                    {b.status === "active" && !boundExists && (
                      <span className="rounded-full border border-danger/40 bg-danger/10 px-2 py-0.5 text-[11px] font-normal text-danger">
                        原 Bot 已删除，请右侧切换
                      </span>
                    )}
                    <span className="rounded-full border border-hairline bg-card px-2 py-0.5 text-[11px] font-normal text-ink-secondary">
                      {b.platform === "feishu" ? "飞书" : "个人微信"} · {b.chatType === "p2p" ? "私聊" : "群聊"}
                    </span>
                    <span
                      className={`text-[11px] font-normal ${b.status === "active" ? "text-success" : "text-ink-tertiary"}`}
                    >
                      {b.status === "active" ? "已启用" : "已停用"}
                    </span>
                  </div>
                  <div className="text-[12px] text-ink-tertiary break-all">
                    {b.label} · 机器人 {b.platformAppId}
                  </div>
                </div>
                {b.status === "active" ? (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {bots.length > 0 && (
                      <select
                        aria-label="切换绑定的 Bot"
                        value={boundExists ? b.botId : ""}
                        onChange={(e) => void handleRebindBot(b.id, e.target.value)}
                        className="rounded-full border border-hairline bg-inset px-3 py-1 text-[12px] text-ink"
                      >
                        {!boundExists && (
                          <option value="" disabled>
                            选择要切换的 Bot…
                          </option>
                        )}
                        {bots.map((item) => {
                          const name = botNames?.[item.botId];
                          return (
                            <option key={item.botId} value={item.botId}>
                              绑定：{name ?? shortId(item.botId)}
                            </option>
                          );
                        })}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleUnbind(b.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-danger/40 text-danger px-3 py-1 text-[12px] hover:bg-danger/10 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      解绑
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleDeleteBinding(b.id)}
                    className="inline-flex items-center gap-1 rounded-full border border-hairline text-ink-secondary px-3 py-1 text-[12px] hover:border-danger/40 hover:text-danger hover:bg-danger/10 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    删除
                  </button>
                )}
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Advanced: Identity Linking & Per-Tenant Allowlists */}
      <details className="rounded-xl border border-hairline bg-card p-4">
        <summary className="cursor-pointer select-none flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 text-[14px] font-semibold text-ink">
            <ShieldCheck className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
            高级：身份绑定与发送人白名单
          </span>
          <span className="text-[12px] text-ink-tertiary">
            已绑定 {weixinIds.length} 个微信 · {feishuIds.length} 个飞书 ·{" "}
            {allowlistCount > 0 ? `白名单 ${allowlistCount} 人` : "白名单未限制"}
          </span>
        </summary>

        <div className="grid gap-4 md:grid-cols-2 pt-4 mt-3 border-t border-hairline">
          <div className="space-y-3">
            <div className="text-[13px] font-medium text-ink">账号身份绑定</div>
            <p className="text-[12px] text-ink-tertiary">
              个人微信扫码时会自动完成绑定；飞书需手动登记允许发消息的飞书 open_id。
            </p>
            <form onSubmit={(e) => void handleBindFeishuIdentity(e)} className="flex gap-2">
              <input
                required
                value={feishuOpenIdInput}
                onChange={(e) => setFeishuOpenIdInput(e.target.value)}
                placeholder="飞书 open_id（ou_xxxx）"
                className="flex-1 min-w-0 rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              />
              <button
                type="submit"
                className="rounded-full bg-control border border-hairline px-3 py-1.5 text-[12px] shrink-0"
              >
                绑定飞书
              </button>
            </form>
            <div className="text-[12px] text-ink-tertiary break-all">
              已绑定飞书：{feishuIds.map((i) => i.feishuOpenId).join(", ") || "无"}
            </div>

            <form onSubmit={(e) => void handleBindWeixinIdentity(e)} className="space-y-2 pt-2 border-t border-hairline">
              <input
                required
                value={weixinOpenIdInput}
                onChange={(e) => setWeixinOpenIdInput(e.target.value)}
                placeholder="微信发送者 ID"
                className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
              />
              <div className="flex gap-2">
                <input
                  required
                  value={weixinIlinkInput}
                  onChange={(e) => setWeixinIlinkInput(e.target.value)}
                  placeholder="iLink 账号 ID（xxx@im.bot）"
                  className="flex-1 min-w-0 rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                />
                <button
                  type="submit"
                  className="rounded-full bg-control border border-hairline px-3 py-1.5 text-[12px] shrink-0"
                >
                  绑定微信
                </button>
              </div>
            </form>
            <div className="text-[12px] text-ink-tertiary break-all">
              已绑定微信：{weixinIds.map((i) => `${i.weixinOpenId} (${i.ilinkAccountId})`).join(", ") || "无"}
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-[13px] font-medium text-ink">本租户发送人白名单（可选）</div>
            <p className="text-[12px] text-ink-tertiary">
              留空表示放行所有已绑定身份的本租户成员；填写后仅允许名单内的发送者与 Bot 对话。
            </p>
            <div className="space-y-1.5">
              <label className="text-[12px] text-ink-secondary block">飞书允许的 open_id（逗号分隔）</label>
              <div className="flex gap-2">
                <input
                  value={feishuAllowlist}
                  onChange={(e) => setFeishuAllowlist(e.target.value)}
                  placeholder="留空则不限制"
                  className="flex-1 min-w-0 rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveAllowlist("feishu")}
                  className="rounded-full bg-control border border-hairline px-3 py-1.5 text-[12px] shrink-0"
                >
                  保存
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[12px] text-ink-secondary block">个人微信允许的发送者 ID（逗号分隔）</label>
              <div className="flex gap-2">
                <input
                  value={weixinAllowlist}
                  onChange={(e) => setWeixinAllowlist(e.target.value)}
                  placeholder="留空则不限制"
                  className="flex-1 min-w-0 rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveAllowlist("weixin")}
                  className="rounded-full bg-control border border-hairline px-3 py-1.5 text-[12px] shrink-0"
                >
                  保存
                </button>
              </div>
            </div>
          </div>
        </div>
      </details>
    </div>
  );
}
