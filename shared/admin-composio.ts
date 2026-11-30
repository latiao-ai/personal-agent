export interface AdminComposioAccount {
  id: string;
  toolkit: string;
  userId: string;
  alias: string | null;
  status: string;
  updatedAt: string | null;
}

export interface AdminComposioAppStat {
  toolkit: string;
  totalCount: number;
  activeCount: number;
  toolCalls: number;
}

export interface AdminComposioUserStat {
  userId: string;
  totalCount: number;
  activeCount: number;
  toolCalls: number;
  toolkits: string[];
}

export interface AdminComposioDailyPoint {
  date: string;
  toolCalls: number;
  managedAppCalls: number;
  errors: number;
}

export interface AdminComposioAuthConfig {
  id: string;
  toolkit: string;
  type: string;
  toolRouterEnabled: boolean;
  createdAt: string;
}

export interface AdminComposioWhiteLabel {
  enabled: boolean;
  brandName: string;
  logoUrl: string;
  customDomain: string;
}

export interface AdminComposioSettings {
  workspaceName: string;
  webhookUrl: string;
  webhookEvents: string[];
  whiteLabel: AdminComposioWhiteLabel;
  ipWhitelist: string[];
}

export interface AdminComposioAuditEntry {
  id: string;
  at: number;
  actorId: string;
  action: string;
  reason: string;
}

export interface AdminComposioOverview {
  configured: boolean;
  mode: "managed" | "self-hosted" | "unavailable";
  keyLast4: string | null;
  projectUserId: string | null;
  projectSessionId: string | null;
  brokerUrl: string | null;
  days: number;
  rangeStart: number;
  rangeEnd: number;
  metrics: {
    toolCalls: number;
    managedAppCalls: number;
    errorRate: number;
    sessions: number;
    activeUsers: number;
    totalAccounts: number;
    activeAccounts: number;
    inactiveAccounts: number;
    activeApps: number;
  };
  dailySeries: AdminComposioDailyPoint[];
  topApps: AdminComposioAppStat[];
  topUsers: AdminComposioUserStat[];
  accounts: AdminComposioAccount[];
  authConfigs: AdminComposioAuthConfig[];
  settings: AdminComposioSettings;
  auditEntries: AdminComposioAuditEntry[];
  fetchedAt: number;
  warning: string | null;
}
