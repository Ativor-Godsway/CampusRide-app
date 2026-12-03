import { useQuery } from "@tanstack/react-query";
import { getDriverBonus, useAuth } from "@rida/mobile-shared";

/**
 * Today's December launch bonus (GET /driver/bonus): the Earnings tab's card.
 * Asked again every minute while the app is open, and right after a trip
 * ends (the trip screen invalidates it), so a new tier shows at once.
 */
export const driverBonusQueryKey = ["driverBonus"];

export function useDriverBonus() {
  const { user } = useAuth();
  return useQuery({
    queryKey: driverBonusQueryKey,
    queryFn: getDriverBonus,
    enabled: user?.role === "DRIVER",
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
}
