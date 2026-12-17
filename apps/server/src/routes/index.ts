import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@prisma/client";
import { config } from "../config";
import type { OtpService } from "../services/otp/OtpService";
import type { PaymentService } from "../services/payment/PaymentService";
import { registerAuthRoutes } from "./auth";
import { registerDemoOtpRoutes } from "./demoOtp";
import { registerWebhookRoutes } from "./webhooks";
import { registerZoneRoutes } from "./zones";
import { registerRideRoutes } from "./rides";
import { registerRatingRoutes } from "./ratings";
import { registerDriverRoutes } from "./driver";
import { installWaitFeeAppMarker } from "../services/ride/waitFee";
import { installAutoAddAppMarker } from "../services/ride/movingFirst";
import { installNextTripAppMarker } from "../services/ride/nextTrip";
import { registerAdminRoutes } from "./admin";
import { registerAdminAccountDeletionRoutes } from "./adminAccountDeletion";
import { registerUssdRoutes } from "./ussd";
import { registerUploadRoutes } from "./uploads";
import { registerSafetyRoutes } from "./safety";
import { registerPlaceRoutes } from "./places";
import { registerPushRoutes } from "./push";
import { registerHealthRoutes } from "./health";
import { registerAppVersionRoutes } from "./appVersion";
import { registerLaunchRoutes } from "./launch";
import { registerServiceHoursRoutes } from "./serviceHours";
import { serviceStatus } from "../services/service/serviceHours";
import { registerNotificationRoutes } from "./notifications";
import { registerAdminPasskeyRoutes } from "./adminPasskeys";
import { registerAdminDashboardRoutes } from "./adminDashboard";
import { registerAdminInsightRoutes } from "./adminInsights";
import { registerAdminDispatchRoutes } from "./adminDispatch";
import { registerAdminPeopleRoutes } from "./adminPeople";
import { registerAdminMoneyRoutes } from "./adminMoney";
import { registerAdminBonusRoutes } from "./adminBonus";
import { registerAdminRideCancelRoutes } from "./adminRideCancel";
import { registerDriverBalanceRoutes } from "./driverBalance";
import { registerScheduledRoutes } from "./scheduled";
import { registerWrappedRoutes } from "./wrapped";
import { registerPortalRoutes } from "./portal";
import { registerFinanceRoutes, type FinanceRouteDeps } from "./finance";
import { registerInvestorRoutes } from "./investor";
import { installAdminActionLog, registerActivityRoutes } from "./activity";
import { createPaystackClient, type PaystackClient } from "../services/commission/paystack";
import { installRateLimits } from "../rateLimit/http";
import { installErrorHandling } from "../http/errors";
import { useRequestValidation } from "../http/validation";

export interface RouteDeps {
  otpService: OtpService;
  paymentService: PaymentService;
  /** Defaults to config; tests switch the dormant channels on to see every route. */
  paymentsEnabled?: boolean;
  ussdEnabled?: boolean;
  /** Paystack (driver commission payments); tests pass a fake. Defaults to the real client from config. */
  paystack?: PaystackClient;
  /** The finance alert texts; tests pass a fake. */
  financeAlert?: FinanceRouteDeps["sendAlert"];
}

/**
 * Every HTTP route the server answers, in one place: index.ts registers
 * exactly this, and the authorization tests register the same thing, so a
 * route can't exist in production without the permission tests (and
 * docs/security/route-inventory.md) knowing about it.
 */
export function registerAllRoutes(
  app: FastifyInstance,
  prisma: PrismaClient,
  deps: RouteDeps,
): void {
  // First: one error shape (no internals leaked) and request ids, then the
  // limits every route registered after it gets.
  useRequestValidation(app);
  installErrorHandling(app);
  installRateLimits(app);
  // A signed-in rider whose app shows the wait timer counts as warned about
  // the wait fee (services/ride/waitFee.ts).
  installWaitFeeAppMarker(app, prisma);
  // A driver whose app can show an auto-added rider with Undo (services/ride/movingFirst.ts).
  installAutoAddAppMarker(app, prisma);
  installNextTripAppMarker(app);
  // Every change an admin makes goes in the activity log.
  installAdminActionLog(app, prisma);

  // /health (Render) and /health/ready (UptimeRobot): unlimited, see health.ts.
  registerHealthRoutes(app, prisma);
  // Public: whether this app version must update first (the "Time to update" screen).
  // GET /app/config also says whether riders can book now (service hours).
  registerAppVersionRoutes(app, undefined, undefined, () => serviceStatus(prisma));
  // Public launch countdown status, its signed-in form, and the admin Settings.
  registerLaunchRoutes(app, prisma);
  // Service hours: the signed-in status, "Notify me when you open", and the admin Settings.
  registerServiceHoursRoutes(app, prisma);

  registerAuthRoutes(app, prisma, deps.otpService);
  registerDemoOtpRoutes(app, prisma, deps.otpService);
  registerWebhookRoutes(
    app,
    prisma,
    deps.paymentService,
    config.moolre.webhookSecret,
    deps.paymentsEnabled ?? config.moolre.paymentsEnabled,
  );
  registerZoneRoutes(app, prisma);
  registerRideRoutes(app, prisma);
  registerRatingRoutes(app, prisma);
  registerDriverRoutes(app, prisma);
  // The driver's commission balance, paying it through Paystack, and Paystack's webhook.
  registerDriverBalanceRoutes(app, prisma, deps.paystack ?? createPaystackClient());
  registerAdminRoutes(app, prisma);
  registerAdminAccountDeletionRoutes(app, prisma, deps.otpService);
  registerUssdRoutes(app, prisma, deps.ussdEnabled ?? config.enableUssd);
  registerUploadRoutes(app);
  registerSafetyRoutes(app, prisma);
  registerPlaceRoutes(app, prisma);
  registerPushRoutes(app, prisma);
  registerNotificationRoutes(app, prisma);
  registerAdminPasskeyRoutes(app, prisma);
  // The admin dashboard v2 (apps/admin): docs/admin-metrics.md.
  registerAdminDashboardRoutes(app, prisma);
  registerAdminInsightRoutes(app, prisma);
  registerAdminDispatchRoutes(app, prisma);
  registerAdminPeopleRoutes(app, prisma);
  registerAdminMoneyRoutes(app, prisma);
  registerAdminBonusRoutes(app, prisma);
  registerAdminRideCancelRoutes(app, prisma);
  // Scheduled Shared rides: rider, driver and admin (services/scheduled).
  registerScheduledRoutes(app, prisma);
  // CampusRide Wrapped: the rider's own story, its public share card, and the admin setting.
  registerWrappedRoutes(app, prisma);
  // Finance and investor portals: portal sign-in and users, the finance
  // books, the investor's feed and analytics, and the activity log.
  registerPortalRoutes(app, prisma);
  registerFinanceRoutes(app, prisma, { sendAlert: deps.financeAlert });
  registerInvestorRoutes(app, prisma);
  registerActivityRoutes(app, prisma);
}
