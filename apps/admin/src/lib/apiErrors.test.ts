/**
 * A failed request says what happened in a few kind words and what to do
 * next: never a status code, a raw server message or a request path (those
 * go to the console), and never a phone number from the address.
 */
import { describe, expect, it, vi } from "vitest";
import { ApiError, failureText, friendlyError, noAnswerMessage, readableServerText, sessionEndedAnswer } from "../api";

vi.spyOn(console, "warn").mockImplementation(() => {});

describe("error messages", () => {
  it("no answer: a calm line, no path, no phone number", () => {
    const text = noAnswerMessage("put", "/admin/launch/push?phone=0241234567");
    expect(text).toBe("We can't reach CampusRide right now. Check your connection and try again.");
    expect(text).not.toMatch(/0241234567|admin|PUT|API/);
  });

  it("never shows status codes or technical server text", () => {
    expect(failureText("Saving launch mode", new ApiError("Admin role required", 403))).toBe("You don't have access to this.");
    expect(failureText("Loading the audit log", new Error("boom"))).toBe("We couldn't load this. Please try again.");
    expect(failureText("Saving prices", new ApiError("from and to must be ISO times", 400))).toBe("That didn't save. Please try again.");
    expect(failureText("Saving prices", new ApiError("Internal Server Error", 500))).toBe("Something went wrong on our side. Please try again in a moment.");
    for (const t of [failureText("Saving", new ApiError("x", 404)), friendlyError(new ApiError("Too many", 429, 60))]) expect(t).not.toMatch(/\d{3}|HTTP/);
  });

  it("keeps our own plain-English answers, which say what to fix", () => {
    expect(failureText("Saving an entry", new ApiError("Upload at least one receipt.", 400))).toBe("Upload at least one receipt.");
    expect(readableServerText("refreshToken is required")).toBe(false);
    expect(readableServerText("A period can be at most 400 days")).toBe(false);
  });

  it("only the server's 'sign-in is over' answer counts as signed out", () => {
    expect(sessionEndedAnswer(new ApiError("x", 401, null, "SESSION_ENDED"))).toBe(true);
    for (const status of [0, 400, 403, 429, 500, 502, 503]) expect(sessionEndedAnswer(new ApiError("x", status))).toBe(false);
    expect(sessionEndedAnswer(new SyntaxError("Unexpected token <"))).toBe(false);
  });
});
