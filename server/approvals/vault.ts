import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { EphemeralSurrogateToken } from "../../shared/approvals.ts";
import { writeFileAtomic } from "../atomic.ts";
import { withoutCloudSecrets } from "../cloud-secrets.ts";

const DEFAULT_TOKEN_TTL_MS = 10 * 60_000;

interface EncryptedVaultEnvelope {
  version: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface ControlPlaneVaultOptions {
  /** Optional encrypted at-rest file path inside DATA_DIR so secrets survive server restarts. */
  filePath?: string;
}

/**
 * Control-plane tenant-isolated Credential Vault and ephemeral surrogate token issuer.
 * Raw secrets stay strictly inside control-plane memory/vault per tenantId; VM agents only
 * ever receive short-lived single-use surrogate tokens embedding budget & tool bounds.
 */
export class ControlPlaneVault {
  private readonly tenantSecrets = new Map<string, Map<string, string>>();
  private readonly tokens = new Map<string, EphemeralSurrogateToken>();
  private readonly now: () => number;
  private readonly filePath: string | null;
  private readonly keyPath: string | null;

  constructor(now: () => number = Date.now, options?: ControlPlaneVaultOptions) {
    this.now = now;
    this.filePath = options?.filePath ?? null;
    this.keyPath = this.filePath ? join(dirname(this.filePath), ".control-plane-vault.key") : null;
    this.loadFromDisk();
  }

  private resolveMasterKey(createIfMissing: boolean): Buffer | null {
    const envKey = process.env.OMB_VAULT_MASTER_KEY?.trim();
    if (envKey) {
      return createHash("sha256").update(envKey).digest();
    }
    if (!this.keyPath) return null;
    if (existsSync(this.keyPath)) {
      const raw = readFileSync(this.keyPath);
      if (raw.length === 32) return raw;
      return createHash("sha256").update(raw).digest();
    }
    if (!createIfMissing) return null;
    mkdirSync(dirname(this.keyPath), { recursive: true });
    const key = randomBytes(32);
    writeFileSync(this.keyPath, key, { mode: 0o600, flag: "wx" });
    return key;
  }

  private loadFromDisk(): void {
    if (!this.filePath || !existsSync(this.filePath)) return;
    try {
      const key = this.resolveMasterKey(false);
      if (!key) return;
      const envelope = JSON.parse(readFileSync(this.filePath, "utf8")) as Partial<EncryptedVaultEnvelope>;
      if (envelope.version !== 1 || !envelope.iv || !envelope.tag || !envelope.ciphertext) return;
      const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64")),
        decipher.final(),
      ]).toString("utf8");
      const payload = JSON.parse(plaintext) as { version?: number; tenants?: Record<string, Record<string, string>> };
      if (!payload.tenants || typeof payload.tenants !== "object") return;
      for (const [tenantId, entries] of Object.entries(payload.tenants)) {
        if (!entries || typeof entries !== "object") continue;
        const bucket = new Map<string, string>();
        for (const [name, value] of Object.entries(entries)) {
          if (typeof value === "string") bucket.set(name, value);
        }
        if (bucket.size > 0) this.tenantSecrets.set(tenantId, bucket);
      }
    } catch (err) {
      console.warn("[control-plane-vault] failed to load persisted vault:", err instanceof Error ? err.message : String(err));
    }
  }

  private persistToDisk(): void {
    if (!this.filePath) return;
    const key = this.resolveMasterKey(true);
    if (!key) return;
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tenants: Record<string, Record<string, string>> = {};
    for (const [tenantId, bucket] of this.tenantSecrets) {
      tenants[tenantId] = Object.fromEntries(bucket);
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ version: 1, tenants }), "utf8"), cipher.final()]);
    const envelope: EncryptedVaultEnvelope = {
      version: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
    writeFileAtomic(this.filePath, `${JSON.stringify(envelope)}\n`, { mode: 0o600 });
  }

  /** Stores a real credential inside a specific tenant's isolated vault partition. */
  setSecret(tenantId: string, name: string, value: string): void {
    let bucket = this.tenantSecrets.get(tenantId);
    if (!bucket) {
      bucket = new Map();
      this.tenantSecrets.set(tenantId, bucket);
    }
    bucket.set(name, value);
    this.persistToDisk();
  }

  /** Control-plane internal lookup for a stored credential; never exposed to VMs or clients. */
  getSecret(tenantId: string, name: string): string | undefined {
    return this.tenantSecrets.get(tenantId)?.get(name);
  }

  /** Lists secret names (never values) registered for a tenant. */
  listSecretNames(tenantId: string): string[] {
    return [...(this.tenantSecrets.get(tenantId)?.keys() ?? [])];
  }

  /** Permanently removes all stored credentials and active surrogate tokens for a tenant on offboarding. */
  purgeTenantSecrets(tenantId: string): number {
    const count = this.tenantSecrets.get(tenantId)?.size ?? 0;
    this.tenantSecrets.delete(tenantId);
    for (const [token, record] of this.tokens) {
      if (record.tenantId === tenantId) {
        this.tokens.delete(token);
      }
    }
    if (count > 0) this.persistToDisk();
    return count;
  }

  /** Issues a short-lived surrogate token scoped to one ticket, tenant, tool list, and budget cap. */
  issueSurrogateToken(input: {
    tenantId: string;
    ticketId: string;
    toolAllowlist: string[];
    maxTokenSpend: number;
    maxBusinessSpend: number;
    currency: string;
    ttlMs?: number;
  }): EphemeralSurrogateToken {
    const now = this.now();
    const record: EphemeralSurrogateToken = {
      token: `stkn_${randomBytes(24).toString("hex")}`,
      tenantId: input.tenantId,
      ticketId: input.ticketId,
      toolAllowlist: [...input.toolAllowlist],
      maxTokenSpend: input.maxTokenSpend,
      maxBusinessSpend: input.maxBusinessSpend,
      currency: input.currency,
      issuedAt: now,
      expiresAt: now + (input.ttlMs ?? DEFAULT_TOKEN_TTL_MS),
      consumed: false,
    };
    this.tokens.set(record.token, record);
    return { ...record, toolAllowlist: [...record.toolAllowlist] };
  }

  /** Consumes a surrogate token once; validates expiry, tenant, tool allowlist, and embedded budget cap. */
  consumeSurrogateToken(input: {
    token: string;
    tenantId: string;
    toolName: string;
    businessSpend?: number;
    tokenSpend?: number;
  }): { ok: true; ticketId: string } | { ok: false; reason: string } {
    const record = this.tokens.get(input.token);
    if (!record) return { ok: false, reason: "token_unknown" };
    if (record.consumed) return { ok: false, reason: "token_already_consumed" };
    if (this.now() > record.expiresAt) {
      record.consumed = true;
      return { ok: false, reason: "token_expired" };
    }
    if (record.tenantId !== input.tenantId) return { ok: false, reason: "tenant_mismatch" };
    if (record.toolAllowlist.length > 0 && !record.toolAllowlist.includes(input.toolName)) {
      return { ok: false, reason: "tool_not_allowed_by_token" };
    }
    if ((input.businessSpend ?? 0) > record.maxBusinessSpend) {
      return { ok: false, reason: "token_business_budget_exceeded" };
    }
    if ((input.tokenSpend ?? 0) > record.maxTokenSpend) {
      return { ok: false, reason: "token_model_budget_exceeded" };
    }
    record.consumed = true;
    return { ok: true, ticketId: record.ticketId };
  }

  /**
   * Builds a sanitized agent process environment: strips cloud secrets and every registered
   * raw secret key/value for this tenant, injecting only the ephemeral surrogate token.
   */
  buildAgentProcessEnv(baseEnv: NodeJS.ProcessEnv, surrogate: EphemeralSurrogateToken): NodeJS.ProcessEnv {
    const sanitized = withoutCloudSecrets(baseEnv);
    const tenantBucket = this.tenantSecrets.get(surrogate.tenantId);
    if (tenantBucket) {
      const secretValues = new Set(tenantBucket.values());
      for (const [key, val] of Object.entries(sanitized)) {
        if (tenantBucket.has(key) || (val !== undefined && secretValues.has(val))) {
          delete sanitized[key];
        }
      }
    }
    sanitized.OMB_SURROGATE_TOKEN = surrogate.token;
    sanitized.OMB_SURROGATE_TICKET_ID = surrogate.ticketId;
    return sanitized;
  }
}
