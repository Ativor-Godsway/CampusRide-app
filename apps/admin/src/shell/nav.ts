import type { IconName } from "../components/Icon";

/** The admin site's pages, in sidebar order. `badge` names the summary count shown beside it. */
export interface NavItem {
  path: string;
  label: string;
  icon: IconName;
  badge?: "safety" | "cash" | "approvals";
  /** On the phone's bottom tab bar (the rest are under More). */
  tab?: boolean;
  /** The sidebar group it sits in (none: at the top). */
  group?: string;
  /** Hidden from the sidebar but still a page (old links keep working). */
  hidden?: boolean;
}

/**
 * Grouped as the owner asked (2026-11-29): Overview · Live · Rides ·
 * Scheduled · Riders · Drivers · Payouts & commission · Places & zones ·
 * Pricing · Settings · Audit log, with the older pages (supply & demand,
 * cancellations, safety, notifications) beside the ones they belong with.
 */
export const NAV: NavItem[] = [
  { path: "/", label: "Overview", icon: "overview", tab: true },
  { path: "/live", label: "Live", icon: "map", tab: true, group: "Operations" },
  { path: "/requests", label: "Requests feed", icon: "list", group: "Operations" },
  { path: "/rides", label: "Rides", icon: "car", tab: true, group: "Operations" },
  { path: "/scheduled", label: "Scheduled", icon: "clock", group: "Operations" },
  { path: "/supply", label: "Supply & demand", icon: "chart", group: "Operations" },
  { path: "/cancellations", label: "Cancellations", icon: "cancel", group: "Operations" },
  { path: "/safety", label: "Safety", icon: "shield", badge: "safety", group: "Operations" },
  { path: "/riders", label: "Riders", icon: "riders", group: "People" },
  { path: "/drivers", label: "Drivers", icon: "driver", badge: "approvals", group: "People" },
  { path: "/money", label: "Payouts & commission", icon: "cash", badge: "cash", tab: true, group: "Money" },
  { path: "/finance", label: "Finance", icon: "cash", group: "Money" },
  { path: "/pricing", label: "Pricing", icon: "tag", group: "Money" },
  { path: "/places", label: "Places & zones", icon: "pin", group: "Setup" },
  { path: "/notifications", label: "Notifications", icon: "bell", group: "Setup" },
  { path: "/settings", label: "Settings", icon: "settings", group: "Setup" },
  { path: "/audit", label: "Audit log", icon: "list", group: "Setup" },
  { path: "/activity", label: "Activity log", icon: "eye", group: "Setup" },
];

export type SiteRole = "ADMIN" | "FINANCE" | "INVESTOR";

/** The investor's pages (read-only): Overview first, the requests feed, the analytics, finance. */
export const INVESTOR_NAV: NavItem[] = [
  { path: "/", label: "Overview", icon: "overview", tab: true },
  { path: "/requests", label: "Requests", icon: "list", tab: true, group: "Activity" },
  { path: "/scheduled", label: "Scheduled", icon: "clock", group: "Activity" },
  { path: "/supply", label: "Supply & demand", icon: "chart", tab: true, group: "Analytics" },
  { path: "/cancellations", label: "Cancellations", icon: "cancel", group: "Analytics" },
  { path: "/finance", label: "Finance", icon: "cash", tab: true, group: "Money" },
];

/** The finance person's page. */
export const FINANCE_NAV: NavItem[] = [{ path: "/finance", label: "Finance", icon: "cash", tab: true }];

/** The pages a role may open, in sidebar order (the server enforces the same). */
export function navForRole(role: SiteRole): NavItem[] {
  return role === "INVESTOR" ? INVESTOR_NAV : role === "FINANCE" ? FINANCE_NAV : NAV;
}

/** The page a role lands on: Overview for admins and the investor, Finance for the finance person. */
export function homeFor(role: SiteRole): string {
  return role === "FINANCE" ? "/finance" : "/";
}

/**
 * Where to be right after signing in: the page the address already names
 * (a link to /supply opens /supply), when this role may open it; otherwise
 * the role's landing page. "/" is a page of its own (Overview), except for
 * the finance person, whose landing page is Finance.
 */
export function afterSignIn(role: SiteRole, path: string, search = ""): string {
  if (path === "/" || !allowedPath(role, path)) return homeFor(role);
  return `${path}${search}`;
}

/** Whether a role may open `path` (/more is everyone's). */
export function allowedPath(role: SiteRole, path: string): boolean {
  if (role === "ADMIN" || path === "/more") return true;
  return navForRole(role).some((n) => n.path === path);
}

/** Old addresses that moved: /cash is now /money. */
export const MOVED: Record<string, string> = { "/cash": "/money" };

/** The nav item a path belongs to ("/drivers" for "/drivers"; null for an unknown path). */
export function navFor(path: string, items: NavItem[] = NAV): NavItem | null {
  return items.find((n) => n.path === path) ?? null;
}

/** The sidebar: items in order, each group's label before its first item. */
export function navGroups(items: NavItem[] = NAV): Array<{ group: string | null; items: NavItem[] }> {
  const out: Array<{ group: string | null; items: NavItem[] }> = [];
  for (const item of items) {
    if (item.hidden) continue;
    const group = item.group ?? null;
    const last = out[out.length - 1];
    if (last && last.group === group) last.items.push(item);
    else out.push({ group, items: [item] });
  }
  return out;
}
