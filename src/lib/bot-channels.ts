import { useEffect, useSyncExternalStore } from "react";

import type { ChannelBinding, ChannelPlatform } from "../../shared/portal";

const EMPTY: readonly ChannelPlatform[] = [];
const listeners = new Set<() => void>();
let snapshot = new Map<string, readonly ChannelPlatform[]>();
let loaded = false;
let inFlight = false;

function emit(): void {
  for (const listener of listeners) listener();
}

function buildMap(bindings: readonly ChannelBinding[]): Map<string, readonly ChannelPlatform[]> {
  const grouped = new Map<string, Set<ChannelPlatform>>();
  for (const binding of bindings) {
    if (binding.status !== "active") continue;
    if (binding.platform !== "weixin" && binding.platform !== "feishu") continue;
    let set = grouped.get(binding.botId);
    if (!set) {
      set = new Set<ChannelPlatform>();
      grouped.set(binding.botId, set);
    }
    set.add(binding.platform);
  }
  const next = new Map<string, readonly ChannelPlatform[]>();
  for (const [botId, platforms] of grouped.entries()) {
    const ordered: ChannelPlatform[] = [];
    if (platforms.has("weixin")) ordered.push("weixin");
    if (platforms.has("feishu")) ordered.push("feishu");
    next.set(botId, ordered);
  }
  return next;
}

export async function refreshBotChannels(): Promise<void> {
  if (typeof fetch !== "function" || typeof window === "undefined") return;
  if (inFlight) return;
  inFlight = true;
  try {
    const res = await fetch("/api/portal/channels/bindings", { credentials: "include" });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as { bindings?: ChannelBinding[] } | null;
    if (!Array.isArray(data?.bindings)) return;
    snapshot = buildMap(data.bindings);
    loaded = true;
    emit();
  } catch {
    // Non-fatal in offline/test environments where portal routes are absent.
  } finally {
    inFlight = false;
  }
}

export function notifyBotChannelsChanged(): void {
  void refreshBotChannels();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBotChannelPlatforms(botId: string): readonly ChannelPlatform[] {
  useEffect(() => {
    if (!loaded && !inFlight) {
      void refreshBotChannels();
    }
  }, []);
  const map = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
  return map.get(botId) ?? EMPTY;
}
