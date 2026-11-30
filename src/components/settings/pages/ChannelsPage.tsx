import { useEffect, useMemo, useState } from "react";

import type { PortalBotSummary } from "../../../../shared/portal";
import { ChannelPlatformsTab } from "../../../portal/ChannelPlatformsTab";
import { useStoreSelector } from "../../../state/store-select";

export function ChannelsPage() {
  const localBots = useStoreSelector((state) => state.bots);
  const [portalBots, setPortalBots] = useState<PortalBotSummary[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetch("/api/portal/bots", { credentials: "include" })
      .then((res) => (res.ok ? (res.json() as Promise<{ bots?: PortalBotSummary[] }>) : null))
      .then((data) => {
        if (active && Array.isArray(data?.bots)) {
          setPortalBots(data.bots);
        }
      })
      .catch(() => {
        // Local bots from store remain available even if portal bot list is empty.
      });
    return () => {
      active = false;
    };
  }, []);

  const bots = useMemo<PortalBotSummary[]>(() => {
    const portalById = new Map<string, PortalBotSummary>();
    for (const bot of portalBots) {
      portalById.set(bot.botId, bot);
    }
    if (localBots.length === 0) {
      return portalBots;
    }
    return localBots.map((bot) => {
      const existing = portalById.get(bot.id);
      return (
        existing ?? {
          botId: bot.id,
          tenantId: "",
          role: "custom",
          enabled: true,
          toolAllowlist: [],
          allowedConnectors: [],
          activeTicketCount: 0,
          updatedAt: 0,
        }
      );
    });
  }, [localBots, portalBots]);

  const botNames = useMemo<Record<string, string>>(() => {
    const names: Record<string, string> = {};
    for (const bot of localBots) {
      if (bot.name?.trim()) {
        names[bot.id] = bot.name.trim();
      }
    }
    return names;
  }, [localBots]);

  return (
    <div data-settings-block="channels" className="flex flex-col gap-4">
      {error && (
        <div className="rounded-xl border border-danger/40 bg-danger/10 px-4 py-2.5 text-[13px] text-danger">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-success/30 bg-success/10 px-4 py-2.5 text-[13px] text-ink">
          {notice}
        </div>
      )}
      <ChannelPlatformsTab
        bots={bots}
        botNames={botNames}
        onNotify={(msg) => {
          setError(null);
          setNotice(msg);
        }}
        onError={(msg) => {
          setNotice(null);
          setError(msg);
        }}
      />
    </div>
  );
}
