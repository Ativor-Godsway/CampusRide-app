import { describe, expect, it, vi } from "vitest";
import { deployedBuild, safeToReload } from "./newVersion";

describe("noticing a new deploy", () => {
  it("reads the deployed build, and says nothing when it can't tell", async () => {
    expect(await deployedBuild(vi.fn(async () => new Response(JSON.stringify({ build: "abc-1" }), { status: 200 })) as unknown as typeof fetch)).toBe("abc-1");
    expect(await deployedBuild(vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch)).toBeNull();
    expect(await deployedBuild(vi.fn(async () => new Response("", { status: 404 })) as unknown as typeof fetch)).toBeNull();
    expect(await deployedBuild(vi.fn(async () => Promise.reject(new TypeError("offline"))) as unknown as typeof fetch)).toBeNull();
  });

  it("reloads only at a safe moment: nothing typed and unsaved, no field being edited", () => {
    const field = (tagName: string) => ({ tagName, isContentEditable: false }) as unknown as Element;
    expect(safeToReload(false, null)).toBe(true);
    expect(safeToReload(false, field("BUTTON"))).toBe(true);
    expect(safeToReload(true, null)).toBe(false);
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) expect(safeToReload(false, field(tag))).toBe(false);
  });
});
