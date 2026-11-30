import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  cloudUsageSummary,
  placeMenuItems,
  planUsageSummary,
  profileInitials,
  profileMenuItems,
  resetsIn,
  accountDot,
  accountLabel,
  toolMenuItems,
  type PlanUsageWindows,
  profileLabel,
} from "./SidebarProfileMenu";
import { platformLabel } from "@/lib/app-links";
import { profileForSession } from "@/lib/session";
import type { SidebarMenuItem } from "./SidebarPopoverMenu";
import { moveMenuItems } from "./AccountMove";
import { moveLine } from "@/lib/cloud-send";
import { InitialsAvatar } from "./Avatar";

describe("profileInitials", () => {
  it("takes the first letter of the first two words", () => {
    expect(profileInitials({ name: "Milind Soni" })).toBe("MS");
    expect(profileInitials({ name: "Ada Byron Lovelace" })).toBe("AB");
  });

  it("falls back to the email, then to a placeholder", () => {
    expect(profileInitials({ email: "you@x.dev" })).toBe("Y");
    expect(profileInitials({})).toBe("?");
    expect(profileInitials(undefined)).toBe("?");
  });

  it("ignores whitespace-only names", () => {
    expect(profileInitials({ name: "   ", email: "you@x.dev" })).toBe("Y");
  });
});

describe("profileLabel", () => {
  it("prefers the name, then the email, then You", () => {
    expect(profileLabel({ name: "Omkar", email: "o@x.dev" })).toBe("Omkar");
    expect(profileLabel({ email: "o@x.dev" })).toBe("o@x.dev");
    expect(profileLabel(undefined)).toBe("You");
  });
});

describe("the sidebar profile for a signed-in visitor", () => {
  it("uses the fallback while the session identity is still loading", () => {
    const visible = profileForSession(
      { name: "Owner", email: "owner@example.test", avatarUrl: "/owner.png" },
      null,
    );
    expect(profileLabel(visible)).toBe("You");
    expect(profileInitials(visible)).toBe("?");
    expect(visible?.avatarUrl).toBeUndefined();
  });

  it("shows the verified email and initials without the configured owner's name or avatar", () => {
    const visible = profileForSession(
      { name: "Owner", email: "owner@example.test", avatarUrl: "/owner.png" },
      { kind: "session", id: "s", label: "Ada's iPad", email: "ada@example.test", scopes: ["client"], expiresAt: 1 },
    );
    expect(profileLabel(visible)).toBe("ada@example.test");
    expect(profileInitials(visible)).toBe("A");
    expect(visible?.avatarUrl).toBeUndefined();
  });
});

describe("platformLabel", () => {
  it("names the platforms we ship, and stays quiet otherwise", () => {
    expect(platformLabel("darwin")).toBe("macOS");
    expect(platformLabel("win32")).toBe("Windows");
    expect(platformLabel("linux")).toBe("Linux");
    expect(platformLabel("freebsd")).toBeNull();
    expect(platformLabel(undefined)).toBeNull();
  });
});

describe("profileMenuItems", () => {
  const noop = () => {};
  const build = (patch: Partial<Parameters<typeof profileMenuItems>[0]> = {}) => profileMenuItems({
    header: { name: "Ada Lovelace", line: "Pro · ada@example.com", avatar: null, onOpen: noop },
    plan: { key: "plan", label: "Plan & billing", onSelect: noop },
    onSettings: noop,
    ...patch,
  });

  it("starts with your account, then Settings and Plan & billing", () => {
    const items = build();
    expect(items.map((item) => item.key)).toEqual(["account", "settings", "plan"]);
    expect(items.filter((item) => item.separatorBefore).map((item) => item.key)).toEqual(["settings"]);
    expect(items[0]).toMatchObject({ label: "Ada Lovelace", subtitle: "Pro · ada@example.com", large: true, chevron: true });
  });

  it("only offers what this window has: no Plan & billing without a plan", () => {
    expect(build({ plan: null }).map((item) => item.key)).toEqual(["account", "settings"]);
  });

  it("opens Your account from the header, whether signed in or not", () => {
    const onOpen = vi.fn();
    for (const line of ["Pro · ada@example.com", "Not signed in"]) build({ header: { name: "Ada", line, avatar: null, onOpen } })[0]!.onSelect();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("ends with the other accounts and Sign out, under a divider", () => {
    const accounts = [{ key: "accounts-sign-out", label: "Sign out", onSelect: noop }];
    const items = build({ accounts });
    expect(items.at(-1)).toMatchObject({ key: "accounts-sign-out", separatorBefore: true });
  });
});

describe("Simple mode's account menu", () => {
  const noop = () => {};
  const tools = toolMenuItems({ activeView: "routines", automationsNeedYou: true, onAutomations: noop, onTeamMap: noop });
  const place = (patch: Partial<Parameters<typeof placeMenuItems>[0]> = {}) => ({
    bridge: { state: async () => ({ local: true, name: "This computer" }), menu: async () => {} },
    current: { local: true, name: "This computer" },
    cloudHome: false,
    onLine: "",
    openMenu: vi.fn(),
    switchable: true,
    ...patch,
  });
  const build = (patch: Partial<Parameters<typeof profileMenuItems>[0]> = {}) => profileMenuItems({
    header: { name: "Ada", line: "Not signed in", avatar: null, onOpen: noop },
    plan: { key: "plan", label: "Plan & billing", onSelect: noop },
    simple: { tools },
    onSettings: noop,
    ...patch,
  });
  const groups = (items: SidebarMenuItem[]) => items.reduce<string[][]>((all, item) => {
    if (item.separatorBefore || all.length === 0) all.push([]);
    all[all.length - 1]!.push(item.key);
    return all;
  }, []);

  it("is the same menu as Advanced, with Automations and Team map in their own group between Settings and Plan & billing", () => {
    const items = build();
    expect(groups(items)).toEqual([
      ["account"],
      ["settings"],
      ["automations", "team-map"],
      ["plan"],
    ]);
  });

  it("adds Files once My Cloud's files are ready and Archived bots while there are any, after Team map", () => {
    const open = vi.fn();
    const items = toolMenuItems({ activeView: "files", automationsNeedYou: false, onAutomations: noop, onTeamMap: noop, onFiles: noop, archived: { count: 3, open } });
    expect(items.map((item) => [item.key, item.active, item.value])).toEqual([["automations", false, undefined], ["team-map", false, undefined], ["files", true, undefined], ["archived", undefined, "3"]]);
    items[3]!.onSelect();
    expect(open).toHaveBeenCalledOnce();
    expect(toolMenuItems({ activeView: "chat", automationsNeedYou: false, onAutomations: noop, onTeamMap: noop, archived: { count: 0, open } }).map((item) => item.key)).toEqual(["automations", "team-map"]);
  });

  it("names the account button after the person and whatever its dot is raised for", () => {
    expect(accountLabel("You", { automationsNeedYou: false, update: null })).toBe("You");
    expect(accountLabel("Ada", { automationsNeedYou: true, update: "Update failed. Try again." })).toBe("Ada · Automations need you · Update failed. Try again.");
  });

  it("adds the move to My Cloud: a short warning once failing, shared with automations, and a quiet segment on its way", () => {
    expect(accountLabel("Omkar", { automationsNeedYou: false, update: null, move: "failed" })).toBe("Omkar · My Cloud move needs you");
    expect(accountLabel("Omkar", { automationsNeedYou: true, update: null, move: "failed" })).toBe("Omkar · My Cloud move and automations need you");
    expect(accountLabel("Omkar", { automationsNeedYou: true, update: "Update ready", move: "failed" })).toBe("Omkar · My Cloud move and automations need you · Update ready");
    expect(accountLabel("Omkar", { automationsNeedYou: false, update: null, move: "sending" })).toBe("Omkar · Moving to My Cloud…");
    expect(accountLabel("Omkar", { automationsNeedYou: true, update: null, move: "sending" })).toBe("Omkar · Automations need you · Moving to My Cloud…");
    expect(accountLabel("Omkar", { automationsNeedYou: false, update: null, move: "done" })).toBe("Omkar");
    expect(accountLabel("Omkar", { automationsNeedYou: true, update: null, move: "done" })).toBe("Omkar · Automations need you");
    expect(accountLabel("Omkar", { automationsNeedYou: false, update: null, move: null })).toBe("Omkar");
  });

  it("raises the avatar's dot red for a failing move like automations, and none on its way or once done", () => {
    expect(accountDot({ automationsNeedYou: false, update: null, move: "failed" })).toBe("danger");
    expect(accountDot({ automationsNeedYou: true, update: null, move: "failed" })).toBe("danger");
    expect(accountDot({ automationsNeedYou: false, update: "news", move: "failed" })).toBe("danger");
    expect(accountDot({ automationsNeedYou: false, update: null, move: "sending" })).toBeNull();
    expect(accountDot({ automationsNeedYou: false, update: null, move: "done" })).toBeNull();
    expect(accountDot({ automationsNeedYou: false, update: "news", move: "done" })).toBe("accent");
    expect(accountDot({ automationsNeedYou: false, update: null, move: null })).toBeNull();
    expect(accountDot({ automationsNeedYou: true, update: null, move: null })).toBe("danger");
    expect(accountDot({ automationsNeedYou: false, update: "failed", move: null })).toBe("danger");
    expect(accountDot({ automationsNeedYou: false, update: "news", move: "sending" })).toBe("accent");
  });

  it("puts the move's row first, in its own group", () => {
    const move = [{ key: "cloud-move", label: "Try My Cloud move again", title: "My Cloud did not answer.", onSelect: noop }];
    expect(groups(build({ move }))).toEqual([
      ["cloud-move"],
      ["account"],
      ["settings"],
      ["automations", "team-map"],
      ["plan"],
    ]);
    expect(groups(build({ move: [] }))[0]).toEqual(["account"]);
  });

  it("gives a moving move one plain row, and a failing one the reason written under its Try again", () => {
    const shape = (item: SidebarMenuItem) => ({ lines: [item.subtitle, item.note].filter(Boolean).length, wrap: item.wrap === true, icon: Boolean(item.icon) });
    const failing = moveMenuItems(moveLine({ phase: "copy", failing: { error: "Some of this computer's things did not reach My Cloud." } }, "local"), { onOpen: noop, onRetry: noop, onClose: noop });
    const moving = moveMenuItems(moveLine({ phase: "copy", chats: { done: 34, total: 120 } }, "local"), { onOpen: noop, onRetry: noop, onClose: noop });
    const items = build({ move: moving });
    expect(groups(items)[0]).toEqual(["cloud-move"]);
    expect(shape(items[0]!)).toEqual({ lines: 0, wrap: false, icon: true });
    const failed = build({ move: failing });
    expect(groups(failed)[0]).toEqual(["cloud-move"]);
    expect(shape(failed[0]!)).toEqual({ lines: 1, wrap: true, icon: true });
    expect(failed[0]!.note).toBe("Some of this computer's things did not reach My Cloud.");
  });

  it("puts the move's row first in Advanced's account menu too, under its own divider", () => {
    const move = [{ key: "cloud-move", label: "Moving to My Cloud…", title: "Moving your bots to My Cloud… 34 of 120 chats", onSelect: noop }];
    expect(groups(build({ simple: undefined, move }))).toEqual([["cloud-move"], ["account"], ["settings", "plan"]]);
    expect(groups(build({ simple: undefined }))).toEqual([["account"], ["settings", "plan"]]);
  });

  it("draws a person instead of a question mark for someone with no name, at the trigger's own size", () => {
    const glyph = createElement("svg", { "data-glyph": "" });
    const nameless = renderToStaticMarkup(createElement(InitialsAvatar, { initials: profileInitials({}), size: 36, fallback: glyph, fontSize: 14 }));
    expect(nameless).toContain("data-glyph");
    expect(nameless).not.toContain("?");
    expect(nameless).toContain("font-size:14px");
    expect(renderToStaticMarkup(createElement(InitialsAvatar, { initials: "AL", size: 50 }))).toContain("font-size:19px");
  });

  it("marks Automations open and needing attention, and Team map plain", () => {
    expect(tools.map((item) => [item.key, item.active, item.attention])).toEqual([["automations", true, true], ["team-map", false, undefined]]);
  });

  it("ticks the current place and switches through the same native menu as the server pill", () => {
    const here = place();
    const items = placeMenuItems(here, { owner: null, onCloudSettings: noop });
    expect(items.map((item) => [item.key, item.label])).toEqual([["place", "This computer"], ["switch-place", "Switch to…"]]);
    expect(items[0]!.trailing).toBeTruthy();
    items[0]!.onSelect();
    items[1]!.onSelect();
    expect(here.openMenu).toHaveBeenCalledTimes(2);
  });

  it("names My Cloud and opens its settings when it is the window's only place, and offers nothing without either", () => {
    const onCloudSettings = vi.fn();
    const home = placeMenuItems(place({ switchable: false, cloudHome: true, onLine: "always on" }), { owner: "ada@example.test", onCloudSettings });
    expect(home.map((item) => [item.label, item.subtitle])).toEqual([["My Cloud", "always on · ada@example.test’s Cloud"]]);
    home[0]!.onSelect();
    expect(onCloudSettings).toHaveBeenCalledOnce();
    expect(placeMenuItems(place({ bridge: undefined, switchable: false }), { owner: null, onCloudSettings })).toEqual([]);
  });

  it("names a team's Cloud by the team", () => {
    const team = placeMenuItems(place({ switchable: false, cloudHome: true, onLine: "" }), { owner: null, name: "Acme Labs", onCloudSettings: noop });
    expect(team.map((item) => item.label)).toEqual(["Acme Labs"]);
  });
});

describe("the usage meta", () => {
  const now = Date.parse("2026-10-27T12:00:00Z");
  const window = (usedPercent: number | null, resetsAt: string | null = null) => ({ available: usedPercent !== null, usedPercent, resetsAt });
  const provider = (patch: Partial<PlanUsageWindows["providers"][number]> = {}) => ({ ok: true, plan: null, weekly: window(null), fiveHour: window(null), ...patch });

  it("reads the tightest weekly window, then the 5-hour one, with when it resets", () => {
    const report = { providers: [provider({ weekly: window(12, "2026-10-30T12:00:00Z") }), provider({ weekly: window(31.6, "2026-10-28T12:00:00Z") }), provider({ ok: false, weekly: window(90) })] };
    expect(planUsageSummary(report, now)).toEqual({ value: "32% used", weekly: true, resets: "Resets tomorrow" });
    expect(planUsageSummary({ providers: [provider({ fiveHour: window(40, "2026-10-27T15:00:00Z") })] }, now)).toEqual({ value: "40% used", weekly: false, resets: "Resets in 3 hours" });
  });

  it("falls back to a plan's monthly budget when it has no rolling window", () => {
    const report = { providers: [provider({ extra: [{ label: "Monthly spend", usedPercent: 9.3 }, { label: "Other", usedPercent: 80 }] })] };
    expect(planUsageSummary(report, now)).toEqual({ value: "9% used" });
    expect(planUsageSummary({ providers: [provider({ extra: [{ label: "Other", usedPercent: 80 }] })] }, now)).toBeNull();
  });

  it("shows nothing without a percent, not even the plan's name", () => {
    expect(planUsageSummary({ providers: [provider({ plan: "Max" })] }, now)).toBeNull();
    expect(planUsageSummary({ providers: [provider()] }, now)).toBeNull();
    expect(planUsageSummary(null, now)).toBeNull();
  });

  it("says when a reset is days away, and nothing once it has passed", () => {
    expect(resetsIn(now + 3 * 86_400_000, now)).toBe("Resets in 3 days");
    expect(resetsIn(now - 1, now)).toBeUndefined();
    expect(resetsIn(null, now)).toBeUndefined();
  });

  it("reads a paid Cloud's tightest meter, and nothing without one", () => {
    const usage = { tier: "pro", resetsAt: Date.parse("2026-11-01T00:00:00Z"), meters: [{ kind: "voice", used: 30, max: 100 }, { kind: "decisions", used: 85, max: 100 }] };
    expect(cloudUsageSummary({ status: "paid", tier: "pro", usage } as never)).toMatchObject({ value: "85% used" });
    expect(cloudUsageSummary({ status: "paid", tier: "pro" } as never)).toBeNull();
    expect(cloudUsageSummary({ status: "none" } as never)).toBeNull();
  });
});
