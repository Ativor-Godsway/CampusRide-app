import { ApiError, GENERIC_TEXT, OFFLINE_TEXT } from "../api";
import { logDetail } from "./log";

/**
 * What the sign-in pages say when something doesn't work: a few calm words
 * and what to do next. The server's own words (and any code) go to the
 * console only.
 */
export type SignInStep = "send" | "verify" | "passkey" | "password";

export function signInError(err: unknown, step: SignInStep): string {
  if (!(err instanceof ApiError)) {
    if (step === "passkey") {
      const name = (err as { name?: string } | null)?.name;
      if (name === "NotAllowedError" || name === "AbortError") return "Passkey sign-in was cancelled. Please try again, or use a phone code.";
      return "This browser can't use a passkey here. Please use a phone code.";
    }
    if (err) logDetail("[sign-in]", err);
    return GENERIC_TEXT;
  }
  logDetail(`[sign-in] ${step}: ${err.status}${err.code ? ` ${err.code}` : ""}: ${err.message}`);
  if (err.status === 0) return OFFLINE_TEXT;
  if (err.code === "ADMIN_PASSKEY_REQUIRED") return "Please sign in with your passkey.";
  if (err.code === "PORTAL_USER_DISABLED") return "This account is turned off. Please contact the CampusRide admin.";
  if (err.code === "PORTAL_LOGIN_FAILED") return "That phone number or password didn't work. Please try again.";
  if (err.code === "ADMIN_NOT_ALLOWED" || err.code === "NOT_AN_ADMIN") return "This number can't sign in here. Please check it and try again.";
  if (err.status === 429) {
    return step === "send" ? "A code is on its way. Please wait a moment before asking for another." : "Too many tries. Please wait a few minutes and try again.";
  }
  if (err.status >= 500) return "Something went wrong on our side. Please try again in a moment.";
  if (step === "verify" && (err.status === 400 || err.status === 401)) return "That code didn't work. Check it and try again.";
  if (step === "passkey") return "That passkey didn't work. Please try again, or use a phone code.";
  if (step === "password" && err.status === 401) return "That phone number or password didn't work. Please try again.";
  if (step === "send" && err.status === 400) return "Please check the phone number and try again.";
  return GENERIC_TEXT;
}
