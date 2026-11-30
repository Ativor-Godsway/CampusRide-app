// @vitest-environment jsdom
/**
 * Saving through the "Save … ?" confirm (ConfirmSubmit), the bug seen on
 * production 2026-11-30: pressing "Save changes" saved nothing and the box
 * came back, in every browser, because the box's own form was caught and
 * held in place of the real one. Here the real Service hours card is
 * filled in (8:30 AM to 7:00 PM, as the owner did), saved through the box,
 * and the request the server gets is checked. And the 12-hour / seconds /
 * half-typed time values every browser can give.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AuthProvider } from "../auth";
import { ConfirmSubmit, resubmit } from "./ConfirmSubmit";
import { ConfirmDialog } from "./ConfirmDialog";
import { ServiceHoursCard, weeklyFromRows } from "../screens/ServiceHoursCard";
import { timeInputValue } from "../lib/clockInput";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.spyOn(console, "warn").mockImplementation(() => {});
vi.spyOn(console, "error").mockImplementation(() => {});

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(node: ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(node);
  });
}

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
  localStorage.clear();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

function button(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`No button "${text}" in: ${document.body.textContent}`);
  return found as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => el.click());
  await settle();
}

/** Types into a controlled input as a browser would (React listens for "input"). */
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ConfirmSubmit", () => {
  it("asks first, then submits the real form once on Save changes (the box goes away)", async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    await mount(
      <ConfirmSubmit what="the prices">
        <form onSubmit={onSubmit}>
          <button type="submit">Save prices</button>
        </form>
      </ConfirmSubmit>,
    );
    await click(button("Save prices"));
    expect(document.body.textContent).toContain("Save the prices?");
    expect(onSubmit).not.toHaveBeenCalled();
    await click(button("Save changes"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("Save the prices?");
    // Cancel: nothing sent.
    await click(button("Save prices"));
    await click(button("Cancel"));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("a card's own confirm box inside (\"Close CampusRide now?\") answers without being caught", async () => {
    const onConfirm = vi.fn();
    await mount(<ConfirmSubmit what="service hours">
        <ConfirmDialog title="Close CampusRide now?" confirmLabel="Close now" onConfirm={onConfirm} onCancel={() => {}} />
      </ConfirmSubmit>);
    await click(button("Close now"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain("Save service hours?");
  });

  it("resubmit works where requestSubmit is missing (older browsers)", () => {
    const form = document.createElement("form");
    const seen = vi.fn();
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      seen();
    });
    Object.defineProperty(form, "requestSubmit", { value: undefined });
    resubmit(form);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe("Settings → Service hours, saved through the confirm", () => {
  const weekly = Array.from({ length: 7 }, () => ({ open: "08:00", close: "17:00" }));
  const settings = {
    setting: { weekly, override: null, closedMessage: null, blockWhenNoDrivers: true, updatedAt: "2026-11-27T18:48:00.000Z", updatedBy: { id: "a1", name: "Ama Admin" } },
    status: { open: true, reason: "SCHEDULE", nextOpenAt: null, closesAt: null, message: null, today: { open: "08:00", close: "17:00" }, serverTime: new Date().toISOString() },
    stateLine: "Open – closes at 5:00 PM",
    driversOnline: 2,
    waiting: 0,
  };

  it("8:30 AM to 7:00 PM every day: the PUT carries 08:30–19:00 and it says Service hours saved", async () => {
    localStorage.setItem("campusride.admin.session", JSON.stringify({ user: { id: "a1", name: "Ama Admin", phone: "", role: "ADMIN" }, accessToken: "admin.jwt.token", refreshToken: "r1", renewedAt: Date.now() }));
    const puts: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
        if (url.pathname === "/admin/service-hours" && init?.method === "PUT") {
          puts.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ status: settings.status }), { status: 200 });
        }
        if (url.pathname === "/admin/service-hours") return new Response(JSON.stringify(settings), { status: 200 });
        return new Response("{}", { status: 200 });
      }),
    );
    await mount(<AuthProvider>
        <ConfirmSubmit what="service hours">
          <ServiceHoursCard />
        </ConfirmSubmit>
      </AuthProvider>);
    await settle();
    await click(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!); // Same hours every day
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Every day opens"]')!, "08:30");
    await type(document.querySelector<HTMLInputElement>('input[aria-label="Every day closes"]')!, "19:00");

    await click(button("Save service hours"));
    expect(document.body.textContent).toContain("Save service hours?");
    expect(puts).toHaveLength(0);
    await click(button("Save changes"));
    await settle();
    expect(puts).toHaveLength(1);
    const sent = puts[0] as { weekly: Array<{ open: string; close: string } | null> };
    expect(sent.weekly).toHaveLength(7);
    expect(sent.weekly.every((d) => d?.open === "08:30" && d.close === "19:00")).toBe(true);
    expect(document.body.textContent).toContain("Service hours saved");
    expect(document.body.textContent).not.toContain("Save service hours?");
  });
});

describe("time field values (12-hour browsers, seconds, half-typed)", () => {
  it("reads every form a browser gives as HH:MM", () => {
    expect(timeInputValue("08:30")).toBe("08:30");
    expect(timeInputValue("19:00")).toBe("19:00");
    expect(timeInputValue("08:30:00")).toBe("08:30");
    expect(timeInputValue("08:30:00.000")).toBe("08:30");
    expect(timeInputValue("8:30")).toBe("08:30");
    expect(timeInputValue("8:30 AM")).toBe("08:30");
    expect(timeInputValue("07:00 PM")).toBe("19:00");
    expect(timeInputValue("7 pm")).toBe("19:00");
    expect(timeInputValue("7:00p.m.")).toBe("19:00");
    expect(timeInputValue("12:00 AM")).toBe("00:00");
    expect(timeInputValue("12:15 PM")).toBe("12:15");
    expect(timeInputValue("")).toBeNull();
    expect(timeInputValue("13:00 PM")).toBeNull();
    expect(timeInputValue("25:00")).toBeNull();
    expect(timeInputValue("8:3")).toBeNull();
  });

  it("the schedule to save: midnight closes as 24:00; a half-typed time is a friendly error naming the day", () => {
    const open = (o: string, c: string) => ({ closed: false, open: o, close: c });
    const rows = [open("08:30 AM", "07:00 PM"), open("08:30:00", "00:00"), { closed: true, open: "", close: "" }, open("8:30", "19:00"), open("08:30", "19:00"), open("08:30", "19:00"), open("08:30", "19:00")];
    const read = weeklyFromRows(rows);
    expect("weekly" in read && read.weekly[0]).toEqual({ open: "08:30", close: "19:00" });
    expect("weekly" in read && read.weekly[1]).toEqual({ open: "08:30", close: "24:00" });
    expect("weekly" in read && read.weekly[2]).toBeNull();
    expect(weeklyFromRows([open("", "19:00")])).toEqual({ error: "Sunday: the opening time isn't complete. Enter a time like 8:30 AM." });
    expect(weeklyFromRows([open("08:30", "")])).toEqual({ error: "Sunday: the closing time isn't complete. Enter a time like 7:00 PM." });
  });
});
