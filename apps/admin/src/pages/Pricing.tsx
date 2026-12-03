import { ConfirmSubmit } from "../components/ConfirmSubmit";
import { Link } from "../lib/router";
import { useInvestorView } from "../lib/useInvestorView";
import { DistancePricingCard } from "../screens/DistancePricingCard";
import { FarPricingCard } from "../screens/FarPricingCard";
import { PricesCard } from "../screens/PricesCard";
import { WaitFeeCard } from "../screens/WaitFeeCard";
import { Page, Section } from "../shell/Page";

/**
 * Pricing: what riders pay. Shared by road distance (2026-12-03: bands,
 * cut-offs, seat discounts, a preview), the flat seat prices and Ride alone,
 * the far-trip surcharge and which places count as the far ends (used only
 * while distance pricing is off), and the pickup wait fee. The same cards as Settings → Pricing; each saves on its own after a
 * confirm. New requests use new prices; requested rides keep theirs.
 */
export function PricingPage() {
  const investor = useInvestorView();
  return (
    <Page title="Pricing" subtitle="What riders pay. New requests use a change at once; rides already requested keep their price.">
      <fieldset className="read-only" disabled={investor.on}>
        <ConfirmSubmit what="the prices">
          <div className="settings-stack">
            <Section title="Shared by distance">
              <DistancePricingCard />
            </Section>
            <Section title="Seat prices and Ride alone">
              <p className="muted small">While Shared is priced by distance, only Ride alone here applies; the Shared seat prices and far trips are kept for switching back.</p>
              <PricesCard />
            </Section>
            <Section title="Far trips (only while distance pricing is off)">
              <FarPricingCard />
            </Section>
            <Section title="Pickup wait fee">
              <WaitFeeCard />
            </Section>
          </div>
        </ConfirmSubmit>
      </fieldset>
      <p className="muted small">
        CampusRide&apos;s commission on each fare is set on <Link to="/money?tab=commission">Payouts &amp; commission</Link>.
      </p>
    </Page>
  );
}
