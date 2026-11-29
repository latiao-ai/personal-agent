import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_BOT_COLOR, DEFAULT_BOT_NAME } from "../../shared/default-bot.ts";
import type { IsolationEngine } from "../isolation/engine.ts";
import type { BotRecord, Store } from "../store.ts";

export type TenantBotStore = Pick<Store, "bots" | "bot" | "createBot">;

const TEST_TENANT_ID = "tenant_test";

function templateFromStore(store: TenantBotStore): Partial<
  Pick<
    BotRecord,
    | "name"
    | "title"
    | "description"
    | "soul"
    | "color"
    | "mascotExpression"
    | "mascotBody"
    | "mascotFaceColor"
    | "mascotBodyColor"
    | "toolScope"
    | "modelSelection"
  >
> {
  const source =
    store.bots.find((bot) => Boolean(bot.defaultBot)) ??
    store.bots.find((bot) => bot.name.trim().toLowerCase() === DEFAULT_BOT_NAME.toLowerCase());
  if (!source) {
    return { name: DEFAULT_BOT_NAME, color: DEFAULT_BOT_COLOR };
  }
  return {
    name: source.name || DEFAULT_BOT_NAME,
    title: source.title,
    description: source.description,
    soul: source.soul,
    color: source.color || DEFAULT_BOT_COLOR,
    ...(source.mascotExpression ? { mascotExpression: source.mascotExpression } : {}),
    ...(source.mascotBody ? { mascotBody: source.mascotBody } : {}),
    ...(source.mascotFaceColor ? { mascotFaceColor: source.mascotFaceColor } : {}),
    ...(source.mascotBodyColor ? { mascotBodyColor: source.mascotBodyColor } : {}),
    ...(source.toolScope ? { toolScope: structuredClone(source.toolScope) } : {}),
    ...(source.modelSelection ? { modelSelection: structuredClone(source.modelSelection) } : {}),
  };
}

function uniquePrimaryBotId(store: TenantBotStore, tenantId: string): string {
  const slug = tenantId.replace(/[^\w-]/g, "_");
  const base = `default-bot-${slug}`;
  if (!store.bot(base)) return base;
  for (let i = 2; ; i += 1) {
    const candidate = `${base}-${i}`;
    if (!store.bot(candidate)) return candidate;
  }
}

/**
 * Registers every unowned legacy bot in `store` to `tenant_test` (idempotent).
 * Bots already registered to another tenant in `vm_bots` are never reassigned.
 */
export function assignLegacyBotsToTenantTest(store: TenantBotStore, isolation: IsolationEngine): number {
  const vm = isolation.store.getTenantVm(TEST_TENANT_ID);
  if (!vm || vm.state === "deleted") return 0;
  const owned = isolation.store.listAllRegisteredBotIds();
  let assigned = 0;
  for (const bot of store.bots) {
    if (owned.has(bot.id)) continue;
    isolation.registerBot({
      tenantId: TEST_TENANT_ID,
      botId: bot.id,
      role: bot.chiefOfStaff || bot.defaultBot ? "lead" : "custom",
    });
    owned.add(bot.id);
    assigned += 1;
  }
  return assigned;
}

/**
 * Provisions a brand-new, empty primary bot for a customer tenant (or claims unowned legacy bots for `tenant_test`).
 * Only static template configuration is shared; messages, memory, files, and sessions remain completely independent.
 */
export function provisionTenantPrimaryBot(
  store: TenantBotStore,
  isolation: IsolationEngine,
  input: { tenantId: string; workDirRoot?: string },
): string | null {
  if (input.tenantId === TEST_TENANT_ID) {
    assignLegacyBotsToTenantTest(store, isolation);
    const existing = isolation.store.listBotProfiles(TEST_TENANT_ID);
    if (existing.length > 0) return existing[0]!.botId;
  }
  const existing = isolation.store.listBotProfiles(input.tenantId);
  if (existing.length > 0) return existing[0]!.botId;

  const botId = uniquePrimaryBotId(store, input.tenantId);
  const vm = isolation.store.getTenantVm(input.tenantId);
  const diskRoot = input.workDirRoot || vm?.diskPath || "";
  const workDir = diskRoot ? join(diskRoot, "workspace", "bots", botId) : undefined;
  if (workDir) {
    mkdirSync(workDir, { recursive: true });
  }
  const template = templateFromStore(store);
  const created = store.createBot(
    {
      ...template,
      ...(workDir ? { cwd: workDir } : {}),
    },
    { id: botId, seedMessages: false },
  );
  isolation.registerBot({
    tenantId: input.tenantId,
    botId: created.id,
    role: "lead",
  });
  return created.id;
}
