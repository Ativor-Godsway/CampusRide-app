import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  bonusEndsText,
  bonusProgressFraction,
  bonusProgressText,
  bonusTierReached,
  bonusUnlockedText,
  sortedTiers,
  type DriverBonusToday,
} from "@rida/shared";
import { Card, ProgressBar, Text, colors, formatCedis, radii, spacing } from "@rida/mobile-shared";
import { Confetti } from "./Confetti";

/** The bonus last seen on this phone per day: a tier going up while the app is open plays the confetti once. */
const seen = new Map<string, number>();

/**
 * Earnings tab → Today: the "December launch bonus" card (GET /driver/bonus;
 * rules in @rida/shared driver/launchBonus.ts). Riders carried today, a bar
 * to the next tier ("13/15 riders: 2 more for GH₵150"), today's bonus, every
 * tier, and "Ends Wed 9 Dec". A new tier while the app is open: confetti and
 * "+GH₵50 bonus unlocked".
 */
export function BonusCard({ bonus }: { bonus: DriverBonusToday }) {
  const [burst, setBurst] = useState(0);
  const [unlocked, setUnlocked] = useState<string | null>(null);

  useEffect(() => {
    const before = seen.get(bonus.day);
    seen.set(bonus.day, bonus.bonusPesewas);
    if (before !== undefined && bonus.bonusPesewas > before) {
      setUnlocked(bonusUnlockedText(bonus.bonusPesewas - before));
      setBurst((n) => n + 1);
    }
  }, [bonus.day, bonus.bonusPesewas]);

  const tiers = sortedTiers(bonus.tiers);
  const reached = bonusTierReached(bonus.countedRiders, tiers);
  const progress = bonusProgressText(bonus.countedRiders, tiers);
  const skipped = bonus.riders - bonus.countedRiders;
  return (
    <Card style={styles.card} accessibilityLabel={`December launch bonus. ${progress}. Bonus today ${formatCedis(bonus.bonusPesewas)}. ${bonusEndsText(bonus.endsOn, bonus.day)}.`}>
      <View style={styles.head}>
        <Text variant="eyebrow" color="brand">
          December launch bonus
        </Text>
        <Text variant="caption" color="secondary">
          {bonusEndsText(bonus.endsOn, bonus.day)}
        </Text>
      </View>
      <View style={styles.row}>
        <View style={styles.grow}>
          <Text variant="title2" tabular>
            {bonus.countedRiders} riders today
          </Text>
          <Text variant="subhead" color="secondary">
            {progress}
          </Text>
        </View>
        <View style={styles.amount}>
          <Text variant="caption" color="secondary">
            Bonus today
          </Text>
          <Text variant="title2" color="brand" tabular>
            {formatCedis(bonus.bonusPesewas)}
          </Text>
        </View>
      </View>
      <ProgressBar progress={bonusProgressFraction(bonus.countedRiders, tiers)} color={colors.green500} trackColor={colors.green50} height={10} />
      {unlocked ? (
        <Text variant="bodyStrong" color="brand" accessibilityLiveRegion="polite">
          🎉 {unlocked}
        </Text>
      ) : null}
      <View style={styles.tiers} accessibilityRole="list">
        {tiers.map((t) => {
          const done = bonus.countedRiders >= t.riders;
          const current = reached?.riders === t.riders;
          return (
            <View key={t.riders} style={[styles.tier, done ? styles.tierDone : null, current ? styles.tierCurrent : null]} accessibilityLabel={`${t.riders} riders: ${formatCedis(t.pesewas)}${done ? ", reached" : ""}`}>
              <Text variant="caption" color={done ? "onBrand" : "secondary"} tabular>
                {t.riders} riders
              </Text>
              <Text variant="bodyStrong" color={done ? "onBrand" : "default"} tabular>
                {formatCedis(t.pesewas)}
              </Text>
            </View>
          );
        })}
      </View>
      <Text variant="caption" color="secondary">
        A rider is each paid seat you drop off today. Trips under {bonus.minTripMeters >= 1000 ? `${bonus.minTripMeters / 1000} km` : `${bonus.minTripMeters} m`} don&apos;t count, and the same rider
        counts at most {bonus.maxPerRiderPerDay} times a day.{skipped > 0 ? ` ${skipped} of today's ${bonus.riders} riders didn't count.` : ""} Starts again at midnight.
      </Text>
      <Confetti run={burst} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing[3], overflow: "hidden" },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  row: { flexDirection: "row", alignItems: "flex-end", gap: spacing[3] },
  grow: { flex: 1, gap: spacing[1] },
  amount: { alignItems: "flex-end" },
  tiers: { flexDirection: "row", flexWrap: "wrap", gap: spacing[2] },
  tier: { paddingVertical: spacing[2], paddingHorizontal: spacing[3], borderRadius: radii.md, backgroundColor: colors.surface2, alignItems: "center", minWidth: 72 },
  tierDone: { backgroundColor: colors.green500 },
  tierCurrent: { borderWidth: 2, borderColor: colors.green700 },
});
