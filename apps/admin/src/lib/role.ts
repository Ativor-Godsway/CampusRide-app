import { useAuth } from "../auth";
import type { SiteRole } from "../shell/nav";

/** The signed-in person's role on this site: ADMIN, FINANCE or INVESTOR. */
export function useSiteRole(): SiteRole {
  const { session } = useAuth();
  const role = session?.user.role;
  return role === "FINANCE" || role === "INVESTOR" ? role : "ADMIN";
}
