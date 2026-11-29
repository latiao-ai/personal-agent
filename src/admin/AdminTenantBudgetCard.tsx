import { useCallback, useEffect, useState } from "react";
import { Gauge, RefreshCw } from "lucide-react";

import type { TenantLlmUsage } from "../../shared/llm-proxy";

interface AdminTenantBudgetCardProps {
  tenantIds: string[];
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

export function AdminTenantBudgetCard({ tenantIds, onNotify, onError }: AdminTenantBudgetCardProps) {
  const options = Array.from(new Set([...tenantIds, "tenant_default"]));
  const [selectedTenant, setSelectedTenant] = useState<string>(options[0] ?? "tenant_default");
  const [usage, setUsage] = useState<TenantLlmUsage | null>(null);
  const [maxTokens, setMaxTokens] = useState("2000000");
  const [maxCost, setMaxCost] = useState("50");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!options.includes(selectedTenant) && options[0]) {
      setSelectedTenant(options[0]);
    }
  }, [options, selectedTenant]);

  const loadUsage = useCallback(async (tenantId: string) => {
    setLoading(true);
    try {
      const res = await api<{ usage: TenantLlmUsage }>(`/api/admin/llm/usage/${encodeURIComponent(tenantId)}`);
      setUsage(res.usage);
      setMaxTokens(String(res.usage.maxTokensPerDay));
      setMaxCost(String(res.usage.maxCostPerDay));
    } catch (err) {
      onError(err instanceof Error ? err.message : "加载租户模型用量失败");
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    if (selectedTenant) {
      void loadUsage(selectedTenant);
    }
  }, [selectedTenant, loadUsage]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const tokensNum = Math.floor(Number(maxTokens));
    const costNum = Number(maxCost);
    if (!Number.isFinite(tokensNum) || tokensNum < 0 || !Number.isFinite(costNum) || costNum < 0) {
      onError("每日额度上限必须为非负数字");
      return;
    }
    setSaving(true);
    try {
      await api(`/api/admin/llm/tenants/${encodeURIComponent(selectedTenant)}/budget`, {
        method: "PUT",
        body: JSON.stringify({ maxTokensPerDay: tokensNum, maxCostPerDay: costNum }),
      });
      onNotify(`已更新租户 ${selectedTenant} 的每日模型额度上限`);
      await loadUsage(selectedTenant);
    } catch (err) {
      onError(err instanceof Error ? err.message : "保存租户额度失败");
    } finally {
      setSaving(false);
    }
  };

  const usedTokens = usage ? usage.inputTokens + usage.outputTokens : 0;

  return (
    <form onSubmit={handleSave} className="rounded-xl border border-hairline bg-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="w-4 h-4 text-ink-secondary" aria-hidden="true" />
          <h3 className="text-[14px] font-medium">租户每日模型额度</h3>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadUsage(selectedTenant)}
          className="inline-flex items-center gap-1 rounded-full border border-hairline bg-control px-3 py-1 text-[12px] hover:bg-ink/[0.06] disabled:opacity-50"
        >
          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          刷新用量
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1 text-[12px] text-ink-secondary">
          <span>选择租户</span>
          <select
            value={selectedTenant}
            onChange={(e) => setSelectedTenant(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink"
          >
            {options.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>

        <label className="space-y-1 text-[12px] text-ink-secondary">
          <span>每日 Token 上限</span>
          <input
            type="number"
            min="0"
            step="10000"
            required
            value={maxTokens}
            onChange={(e) => setMaxTokens(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink tabular-nums"
          />
        </label>

        <label className="space-y-1 text-[12px] text-ink-secondary">
          <span>每日费用上限（元）</span>
          <input
            type="number"
            min="0"
            step="1"
            required
            value={maxCost}
            onChange={(e) => setMaxCost(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-inset px-3 py-1.5 text-[13px] text-ink tabular-nums"
          />
        </label>
      </div>

      {usage && (
        <div className="text-[12px] text-ink-secondary tabular-nums">
          今日（UTC {usage.date}）已用 {usedTokens.toLocaleString()} / {usage.maxTokensPerDay.toLocaleString()} tokens
          （输入 {usage.inputTokens.toLocaleString()} · 输出 {usage.outputTokens.toLocaleString()}），费用 ¥
          {usage.cost.toFixed(4)} / ¥{usage.maxCostPerDay}
        </div>
      )}

      <div>
        <button
          type="submit"
          disabled={saving}
          className="rounded-full bg-ink text-app px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
        >
          {saving ? "保存中…" : "保存租户额度"}
        </button>
      </div>
    </form>
  );
}
