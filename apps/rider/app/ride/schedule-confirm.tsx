import { useMemo, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Image, ScrollView, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { TripEnd } from "@rida/shared";
import {
  DEFAULT_SCHEDULE_SETTINGS,
  freeCancelText,
  pickupAroundText,
  scheduledConfirmLine,
  seatsWord,
  strikeRuleText,
  tripEndBody,
  tripEndFromParams,
} from "@rida/shared";
import {
  BackButton,
  Button,
  FadeIn,
  Screen,
  Text,
  bookScheduledRide,
  colors,
  formatCedis,
  goHome,
  illustrations,
  myScheduledRideQueryKey,
  radii,
  scheduleErrorCode,
  scheduleErrorText,
  serverNow,
  spacing,
  spokenCedis,
} from "@rida/mobile-shared";
import { haptics } from "../../lib/haptics";

/** The Reserve button: "Reserve seat · GH₵7", "Reserve 2 seats · GH₵14". */
export function reserveLabel(seats: number, fare: number): string {
  return `${seats > 1 ? `Reserve ${seats} seats` : "Reserve seat"} · ${formatCedis(fare)}`;
}

/**
 * The confirm screen's words for when: "Pickup around 8:58 AM. We'll remind
 * you 30 min before." and "Free to cancel until 8:50 AM tomorrow. After
 * that, …" (the rule as it is: free until `freeCancel` minutes before the
 * arrive-by time). Without a pickup estimate (an older server), the old line.
 */
export function confirmTimeWords(
  arriveBy: number,
  now: number,
  params: { pickupLead?: string; freeCancel?: string; strikes?: string; blockDays?: string },
): { pickup: string; cancel: string; rule: string } {
  const lead = Number(params.pickupLead);
  const freeMinutes = Number(params.freeCancel) || DEFAULT_SCHEDULE_SETTINGS.freeCancelMinutes;
  return {
    pickup: Number.isFinite(lead) && lead > 0 ? pickupAroundText(arriveBy - lead * 60_000) : "We remind you before pickup",
    cancel: freeCancelText(arriveBy - freeMinutes * 60_000, now),
    rule: strikeRuleText({
      strikesToBlock: Number(params.strikes) || DEFAULT_SCHEDULE_SETTINGS.strikesToBlock,
      blockDays: Number(params.blockDays) || DEFAULT_SCHEDULE_SETTINGS.blockDays,
    }),
  };
}

/**
 * Confirm a scheduled ride, step 3 of 3: "Scheduled · arrive by 9:20 AM ·
 * Tomorrow", the trip, seats, the car to join if one was picked, the price
 * (cash on the day), about when pickup is, and the free-cancel rule, then Reserve.
 */
export default function ScheduleConfirmScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<Record<string, string>>();
  const pickup = useMemo<TripEnd | null>(() => tripEndFromParams("pickup", params), [params]);
  const dropoff = useMemo<TripEnd | null>(() => tripEndFromParams("dropoff", params), [params]);
  const seats = Math.max(1, Number(params.seats) || 1);
  const fare = Number(params.fare) || 0;
  const arriveBy = Date.parse(params.arriveBy ?? "");
  const [busy, setBusy] = useState(false);
  const words = Number.isFinite(arriveBy) ? confirmTimeWords(arriveBy, serverNow(), params) : null;

  async function reserve() {
    if (!pickup || !dropoff || !Number.isFinite(arriveBy)) return;
    setBusy(true);
    try {
      await bookScheduledRide({
        arriveBy: new Date(arriveBy).toISOString(),
        pickup: tripEndBody(pickup),
        dropoff: tripEndBody(dropoff),
        seats,
        shownFarePesewas: fare,
        carId: params.carId ?? null,
      });
      haptics.success();
      await queryClient.invalidateQueries({ queryKey: myScheduledRideQueryKey });
      goHome(router);
    } catch (err) {
      const code = scheduleErrorCode(err);
      Alert.alert(code === "SLOT_CLOSED" ? "That time has closed" : code === "FARE_CHANGED" ? "The price changed" : "Couldn't reserve", scheduleErrorText(err), [
        { text: "Choose again", onPress: () => router.back() },
      ]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen edges={["top", "bottom"]} noPadding style={styles.page}>
      <ScrollView contentContainerStyle={styles.content}>
        <BackButton />
        <FadeIn style={styles.hero}>
          <Image source={illustrations.carShared} style={styles.art} resizeMode="contain" accessibilityIgnoresInvertColors />
          <View style={styles.badge}>
            <Ionicons name="calendar" size={16} color={colors.onBrand} />
            <Text variant="bodyStrong" color="onBrand">
              {Number.isFinite(arriveBy) ? scheduledConfirmLine(arriveBy, serverNow()) : "Scheduled"}
            </Text>
          </View>
        </FadeIn>
        <Text variant="title1" accessibilityRole="header">
          Confirm your scheduled ride
        </Text>

        <FadeIn delay={80} style={styles.card}>
          <View style={styles.stop}>
            <View style={[styles.dot, { backgroundColor: colors.green500 }]} />
            <View style={styles.flex}>
              <Text variant="caption" color="tertiary">
                Pickup
              </Text>
              <Text variant="bodyStrong">{pickup?.label ?? "Pickup"}</Text>
            </View>
          </View>
          <View style={styles.line} />
          <View style={styles.stop}>
            <View style={[styles.dot, { backgroundColor: colors.ink }]} />
            <View style={styles.flex}>
              <Text variant="caption" color="tertiary">
                Drop-off
              </Text>
              <Text variant="bodyStrong">{dropoff?.label ?? "Drop-off"}</Text>
            </View>
          </View>
        </FadeIn>

        <FadeIn delay={140} style={styles.facts}>
          <Fact icon="people-outline" text={`Shared · ${seatsWord(seats)}`} />
          {params.driver ? <Fact icon="car-outline" text={`Joining ${params.driver}'s car`} /> : <Fact icon="car-outline" text="We confirm your driver as the car fills" />}
          <Fact icon="cash-outline" text={`${formatCedis(fare)} · cash on the day`} />
          <Fact icon="notifications-outline" text={words?.pickup ?? "We remind you before pickup"} />
          {words ? <Fact icon="close-circle-outline" text={`${words.cancel}.`} note={words.rule} /> : null}
        </FadeIn>
      </ScrollView>
      <View style={styles.footer}>
        <Button
          label={reserveLabel(seats, fare)}
          loading={busy}
          onPress={() => void reserve()}
          accessibilityHint={`${seatsWord(seats)}, ${spokenCedis(fare)}, paid in cash`}
        />
      </View>
    </Screen>
  );
}

function Fact({ icon, text, note }: { icon: keyof typeof Ionicons.glyphMap; text: string; note?: string }) {
  return (
    <View style={styles.fact}>
      <View style={styles.factIcon}>
        <Ionicons name={icon} size={18} color={colors.green700} />
      </View>
      <View style={[styles.flex, styles.factText]}>
        <Text variant="subhead">{text}</Text>
        {note ? (
          <Text variant="caption" color="tertiary">
            {note}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: colors.surface },
  content: { padding: spacing.gutter, gap: spacing[4], paddingBottom: spacing[8] },
  hero: { alignItems: "center", gap: spacing[3] },
  art: { width: 220, height: 130 },
  badge: { flexDirection: "row", alignItems: "center", gap: spacing[2], backgroundColor: colors.green500, borderRadius: radii.full, paddingHorizontal: spacing[4], paddingVertical: spacing[2] },
  card: { borderRadius: radii.lg, backgroundColor: colors.surface2, padding: spacing[4] },
  stop: { flexDirection: "row", alignItems: "center", gap: spacing[3] },
  dot: { width: 12, height: 12, borderRadius: 6 },
  line: { width: 2, height: 18, backgroundColor: colors.line, marginLeft: 5, marginVertical: 2 },
  flex: { flex: 1 },
  facts: { gap: spacing[4], padding: spacing[4], borderRadius: radii.lg, borderWidth: 1, borderColor: colors.line },
  fact: { flexDirection: "row", alignItems: "flex-start", gap: spacing[3] },
  factText: { minHeight: 32, justifyContent: "center" },
  factIcon: { width: 32, height: 32, borderRadius: radii.full, backgroundColor: colors.green50, alignItems: "center", justifyContent: "center" },
  footer: { paddingHorizontal: spacing.gutter, paddingTop: spacing[3], paddingBottom: spacing[2], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
});
