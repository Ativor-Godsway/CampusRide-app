import { describe, expect, it } from "vitest";
import { afterSignIn, allowedPath, homeFor, navForRole } from "../shell/nav";
import { usableSession, type Session } from "../auth";
import { portalHost } from "./PasswordLogin";
import { fitWithin } from "../finance/upload";
import { accountsFor } from "../finance/EntryForm";
import { stageLine } from "../pages/RequestsFeed";
import { activityLabel, deviceLabel } from "../pages/Activity";
import { generatePassword } from "../screens/PortalUsersCard";
import type { FeedRow, FinanceEntry } from "../api";

describe("each role lands only on its own pages", () => {
  it("finance: the finance page only", () => {
    expect(navForRole("FINANCE").map((n) => n.path)).toEqual(["/finance"]);
    expect(homeFor("FINANCE")).toBe("/finance");
    for (const p of ["/", "/requests", "/rides", "/settings", "/activity"]) expect(allowedPath("FINANCE", p)).toBe(false);
  });

  it("investor: requests, analytics and finance; no admin pages", () => {
    expect(homeFor("INVESTOR")).toBe("/");
    expect(navForRole("INVESTOR")[0]!.path).toBe("/");
    for (const p of ["/requests", "/", "/supply", "/cancellations", "/finance"]) expect(allowedPath("INVESTOR", p)).toBe(true);
    for (const p of ["/rides", "/riders", "/drivers", "/live", "/settings", "/activity", "/money"]) expect(allowedPath("INVESTOR", p)).toBe(false);
  });

  it("after signing in: the linked page when allowed, else the landing page", () => {
    expect(afterSignIn("INVESTOR", "/")).toBe("/");
    expect(afterSignIn("INVESTOR", "/supply", "?from=x")).toBe("/supply?from=x");
    expect(afterSignIn("INVESTOR", "/requests")).toBe("/requests");
    expect(afterSignIn("INVESTOR", "/settings")).toBe("/");
    expect(afterSignIn("FINANCE", "/")).toBe("/finance");
    expect(afterSignIn("FINANCE", "/supply")).toBe("/finance");
    expect(afterSignIn("FINANCE", "/finance", "?entry=abc")).toBe("/finance?entry=abc");
    expect(afterSignIn("ADMIN", "/")).toBe("/");
    expect(afterSignIn("ADMIN", "/activity")).toBe("/activity");
    expect(navForRole("ADMIN")[0]!.path).toBe("/");
  });

  it("admin: everything, plus Finance and the Activity log", () => {
    const paths = navForRole("ADMIN").map((n) => n.path);
    expect(paths).toEqual(expect.arrayContaining(["/finance", "/activity", "/requests", "/settings"]));
  });
});

describe("sessions", () => {
  const user = { id: "u", name: "Bill", phone: "", role: "FINANCE" as const };
  it("a portal session needs a portal token and a portal role", () => {
    expect(usableSession({ user, accessToken: "crp_abc", kind: "portal" } as Session)).toBe(true);
    expect(usableSession({ user, accessToken: "eyJhbGciOi", kind: "portal" } as Session)).toBe(false);
    expect(usableSession({ user: { ...user, role: "ADMIN" }, accessToken: "crp_abc", kind: "portal" } as Session)).toBe(false);
    expect(usableSession({ user, accessToken: "crp_abc" } as Session)).toBe(false);
    expect(usableSession({ user: { ...user, role: "ADMIN" }, accessToken: "eyJ" } as Session)).toBe(true);
  });

  it("the portal sub-domains open on the password form", () => {
    expect(portalHost("investor.campusride.app")).toBe("investor");
    expect(portalHost("finance.campusride.app")).toBe("finance");
    expect(portalHost("campusride-admin.onrender.com")).toBeNull();
  });

  it("generated passwords are long and avoid look-alike characters", () => {
    const p = generatePassword();
    expect(p).toHaveLength(14);
    expect(p).not.toMatch(/[0O1lI]/);
  });
});

describe("finance helpers", () => {
  it("photos shrink to 1600 px on the long side, never grow", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it("a transfer, and the correction of one, need both balances", () => {
    expect(accountsFor("TRANSFER", "main", "float", null)).toEqual(["main", "float"]);
    expect(accountsFor("OUT", "float", "", null)).toEqual(["float"]);
    const original = { account: { id: "main", name: "Main" }, toAccount: { id: "float", name: "Float" } } as FinanceEntry;
    expect(accountsFor("CORRECTION", "", "", original)).toEqual(["main", "float"]);
  });
});

describe("requests feed and activity words", () => {
  it("stage times in one line", () => {
    const row = { times: { requested: "2026-11-30T10:00:00Z", accepted: "2026-11-30T10:01:00Z", driverArrived: null, pickedUp: "2026-11-30T10:08:00Z", completed: "2026-11-30T10:20:00Z", cancelled: null, noDriver: null } } as FeedRow;
    expect(stageLine(row)).toMatch(/^Accepted .* · Picked up .* · Completed /);
  });

  it("devices and actions in words", () => {
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit Version/17.0 Mobile Safari/604.1")).toBe("Safari on iPhone");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36")).toBe("Chrome on Mac");
    expect(activityLabel("portal.login.failure")).toBe("Sign-in refused");
    expect(activityLabel("admin.sign_out_everywhere")).toBe("Signed out everywhere");
    expect(activityLabel("portal_user.sign_out")).toBe("Signed a portal user out everywhere");
  });
});
