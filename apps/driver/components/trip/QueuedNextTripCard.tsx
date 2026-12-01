import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { NEXT_TRIP_OFFER_TITLE, queuedNextTripLine, type QueuedNextTrip } from "@rida/shared";
import { Text, colors, radii, spacing } from "@rida/mobile-shared";

/**
 * On the trip screen while a next trip is queued (rides/nextTrip.ts): what
 * comes after this trip, about when the driver reaches its pickup, and
 * "Give back" (the rider's request then searches again).
 */
export function QueuedNextTripCard({ trip, onGiveBack }: { trip: QueuedNextTrip; onGiveBack: () => void }) {
  const minutes = Math.max(1, Math.round(trip.minutesToPickup));
  return (
    <View
      style={styles.card}
      accessible
      accessibilityLabel={`${NEXT_TRIP_OFFER_TITLE}. ${queuedNextTripLine(trip)}. About ${minutes} minutes to the pickup.`}
      testID="queued-next-trip"
    >
      <Ionicons name="time-outline" size={18} color={colors.amber700} />
      <View style={styles.text}>
        <Text variant="caption" color="secondary">
          {NEXT_TRIP_OFFER_TITLE}
        </Text>
        <Text variant="bodyStrong" numberOfLines={1}>
          {queuedNextTripLine(trip)}
        </Text>
        <Text variant="caption" color="secondary">
          {trip.riderFirstName ? `${trip.riderFirstName} · ` : ""}Pickup in about {minutes} min
        </Text>
      </View>
      <Pressable onPress={onGiveBack} accessibilityRole="button" accessibilityLabel="Give back the next trip" hitSlop={8}>
        <Text variant="bodyStrong" color="danger">
          Give back
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[3],
    padding: spacing[3],
    borderRadius: radii.md,
    backgroundColor: colors.amber50,
  },
  text: { flex: 1, gap: 2 },
});
