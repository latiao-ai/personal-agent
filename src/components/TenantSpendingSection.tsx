import { useCallback, useEffect, useState } from "react";
import type { PortalTenantLlmUsageView } from "../../shared/llm-proxy";
import type { PortalSpendOverview } from "../../shared/portal";

interface TenantSpendingData {
  usage: PortalTenantLlmUsageView | null;
  spend: PortalSpendOverview | null;
}

async function fetchPortalJson<T>(path: string): Promise<T | null> {
  const res = await fetch(path, { credentials: "include" });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

/**
 * Tenant-scoped spending and LLM usage view shown inside Settings -> Spending
 * when signed in as a customer portal session (instead of blocking with an admin-only notice).
 */
export function TenantSpendingSection() {
  const [data, setData] = useState<TenantSpendingData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [usageRes, spendRes] = await Promise.all([
        fetchPortalJson<{ usage: PortalTenantLlmUsageView }>("/api/portal/llm/usage"),
        fetchPortalJson<{ spend: PortalSpendOverview }>("/api/portal/spend"),
      ]);
      if (!usageRes && !spendRes) {
        setError("暂时无法获取当前账号的用量数据，请稍后重试。");
        setData(null);
      } else {
        setData({ usage: usageRes?.usage ?? null, spend: spendRes?.spend ?? null });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加载用量数据失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return <p className="text-[13px] text-ink-secondary">正在加载用量数据…</p>;
  }

  if (error && !data) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-hairline bg-card p-4">
        <p role="alert" className="text-[13px] text-danger">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="ui-button ui-button-sm shrink-0"
        >
          重试
        </button>
      </div>
    );
  }

  const usage = data?.usage ?? null;
  const spend = data?.spend ?? null;
  const hasUnpricedUsage =
    usage !== null &&
    ((usage.todayTokens > 0 && usage.todayRevenue === 0) || (usage.monthTokens > 0 && usage.monthRevenue === 0));
  const alignedMonthTokenCost = Math.max(spend?.tokenSpend.month ?? 0, usage?.monthRevenue ?? 0);
  const alignedDayTokenCost = Math.max(spend?.tokenSpend.day ?? 0, usage?.todayRevenue ?? 0);

  return (
    <div data-tenant-spending="" className="flex flex-col gap-5">
      {usage && (
        <section className="space-y-3 rounded-xl border border-hairline bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-ink">模型用量</h3>
            <span className="rounded-full bg-inset px-2.5 py-0.5 font-mono text-[11px] text-ink-secondary">
              当前模型：{usage.activeModel ?? "暂未配置"}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1 rounded-lg border border-hairline bg-panel p-3">
              <div className="text-[12px] text-ink-secondary">今日用量</div>
              <div className="text-[15px] font-semibold tabular-nums text-ink">
                {usage.todayTokens.toLocaleString()} tokens
              </div>
              <div className="text-[12px] tabular-nums text-ink-tertiary">
                费用：{usage.todayRevenue.toFixed(4)} {usage.currency}
              </div>
            </div>
            <div className="space-y-1 rounded-lg border border-hairline bg-panel p-3">
              <div className="text-[12px] text-ink-secondary">当月累计（{usage.month}）</div>
              <div className="text-[15px] font-semibold tabular-nums text-ink">
                {usage.monthTokens.toLocaleString()} tokens
              </div>
              <div className="text-[12px] tabular-nums text-ink-tertiary">
                费用：{usage.monthRevenue.toFixed(4)} {usage.currency}
              </div>
            </div>
            <div className="space-y-1 rounded-lg border border-hairline bg-panel p-3">
              <div className="text-[12px] text-ink-secondary">今日剩余额度</div>
              <div className="text-[15px] font-semibold tabular-nums text-ink">
                {usage.remainingTokensToday.toLocaleString()} tokens
              </div>
              <div className="text-[12px] tabular-nums text-ink-tertiary">
                剩余费用：{usage.remainingCostToday.toFixed(2)} / {usage.maxCostPerDay} {usage.currency}
              </div>
            </div>
          </div>
          {hasUnpricedUsage && (
            <p className="text-[12px] leading-relaxed text-ink-secondary">
              当前模型单价为 0，因此费用显示为 0.0000 {usage.currency}。如需按量计费，请联系管理员在运营后台（/admin → 模型配置）设置输入/输出售价（元 / 1M token）。
            </p>
          )}
        </section>
      )}

      {spend && (
        <section className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 rounded-xl border border-hairline bg-card p-4">
            <div className="text-[13px] font-medium text-ink-secondary">模型费用预算（{spend.currency}）</div>
            <div className="text-[17px] font-semibold tabular-nums text-ink">
              本月 {alignedMonthTokenCost.toFixed(2)} / {spend.policy.tokenMonthly.toLocaleString()}
            </div>
            <div className="text-[12px] tabular-nums text-ink-tertiary">
              今日 {alignedDayTokenCost.toFixed(2)} / 日上限 {spend.policy.tokenDaily.toLocaleString()} {spend.currency}
            </div>
          </div>
          <div className="space-y-1.5 rounded-xl border border-hairline bg-card p-4">
            <div className="text-[13px] font-medium text-ink-secondary">业务消耗（{spend.currency}）</div>
            <div className="text-[17px] font-semibold tabular-nums text-ink">
              本月 {spend.businessSpend.month} / {spend.policy.businessMonthly}
            </div>
            <div className="text-[12px] tabular-nums text-ink-tertiary">
              今日 {spend.businessSpend.day} / 日上限 {spend.policy.businessDaily} · 单笔上限 {spend.policy.businessPerTx}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
