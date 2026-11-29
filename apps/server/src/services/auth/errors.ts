/**
 * Typed errors for the auth service. Routes map these to HTTP status codes
 * (see routes/auth.ts).
 */

/**
 * Thrown by verifyOtp when there is no matching unconsumed OTP, the code is
 * wrong, or the OTP has just been invalidated by exceeding max attempts.
 */
export class InvalidOtpError extends Error {
  readonly phone: string;

  constructor(phone: string) {
    super(`Invalid or missing OTP for ${phone}`);
    this.name = "InvalidOtpError";
    this.phone = phone;
  }
}

/** Thrown by verifyOtp when the matching OTP has expired. */
export class OtpExpiredError extends Error {
  readonly phone: string;

  constructor(phone: string) {
    super(`OTP for ${phone} has expired`);
    this.name = "OtpExpiredError";
    this.phone = phone;
  }
}

/**
 * Thrown by verifyOtp when this attempt pushes attemptCount past
 * OTP_MAX_VERIFY_ATTEMPTS — the OTP is invalidated as part of throwing this.
 */
export class OtpAttemptsExceededError extends Error {
  readonly phone: string;

  constructor(phone: string) {
    super(`Too many incorrect attempts for ${phone}'s OTP — request a new code`);
    this.name = "OtpAttemptsExceededError";
    this.phone = phone;
  }
}

/** Thrown by signup when the phone is already registered. */
/** Sign-up without "I'm 18 or older and I agree to the Terms and Privacy Policy" ticked. */
export class TermsNotConfirmedError extends Error {
  constructor() {
    super(
      "Tick \"I'm 18 or older and I agree to the Terms and Privacy Policy\" to sign up. If you don't see it, update the app.",
    );
    this.name = "TermsNotConfirmedError";
  }
}

export class PhoneAlreadyRegisteredError extends Error {
  readonly phone: string;

  constructor(phone: string) {
    super(`Phone ${phone} is already registered`);
    this.name = "PhoneAlreadyRegisteredError";
    this.phone = phone;
  }
}

/** Thrown by login when no user exists for the given phone. */
export class UserNotFoundError extends Error {
  readonly phone: string;

  constructor(phone: string) {
    super(`No account found for ${phone} — please sign up first`);
    this.name = "UserNotFoundError";
    this.phone = phone;
  }
}

/** Thrown by refresh/logout when the refresh token is missing, revoked, or expired. */
export class InvalidRefreshTokenError extends Error {
  constructor() {
    super("Refresh token is invalid, revoked, or expired");
    this.name = "InvalidRefreshTokenError";
  }
}

/**
 * Thrown when an ALREADY-CONSUMED refresh token is presented again. Because
 * every successful refresh revokes the token it rotated out, a second use of
 * that same token means a copy is in circulation. Rider and driver apps: the
 * whole rotation family is revoked before this is thrown. Admin site
 * (2026-11-29): only that stale copy is refused and the login is left alone,
 * and a missing answer to a renewal is a retry, not this (authService.retryHead).
 *
 * Extends InvalidRefreshTokenError so existing callers keep their behaviour
 * (the route must answer identically either way — telling an attacker that
 * their stolen token was detected is free intelligence). It exists as a
 * distinct type purely so the server can LOG the theft signal.
 */
export class RefreshTokenReuseError extends InvalidRefreshTokenError {
  constructor(public readonly userId: string) {
    super();
    this.name = "RefreshTokenReuseError";
  }
}

/**
 * Thrown when a short-lived verification token (issued by /auth/verify-otp)
 * is missing, malformed, expired, or for the wrong purpose.
 */
export class InvalidVerificationTokenError extends Error {
  constructor() {
    super("Verification token is invalid, expired, or for the wrong purpose");
    this.name = "InvalidVerificationTokenError";
  }
}

/** An ADMIN account whose phone isn't on ADMIN_PHONE_ALLOWLIST tried to log in. */
export class AdminNotAllowedError extends Error {
  constructor(readonly userId: string) {
    super("This account can't use the admin site.");
    this.name = "AdminNotAllowedError";
  }
}

/** An admin who has a passkey tried to sign in with a phone code while ADMIN_OTP_FALLBACK is off. */
export class AdminPasskeyRequiredError extends Error {
  readonly code = "ADMIN_PASSKEY_REQUIRED";
  constructor(readonly userId: string) {
    super("Sign in with your passkey (Face ID or Touch ID). Phone codes are off for admins with a passkey.");
    this.name = "AdminPasskeyRequiredError";
  }
}

/** A non-admin account tried to log in through the admin site. */
export class NotAnAdminError extends Error {
  constructor(readonly userId: string) {
    super("This account is not an administrator.");
    this.name = "NotAnAdminError";
  }
}

/**
 * An admin's number was taken off the allowlist: the whole login is revoked
 * and must start again.
 */
export class AdminSessionEndedError extends Error {
  constructor(
    readonly userId: string,
    readonly reason: "not_allowlisted",
  ) {
    super("Your admin session has ended. Sign in again.");
    this.name = "AdminSessionEndedError";
  }
}
