import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { NEXT_TRIP_OFFER_TITLE, queuedNextTripLine, type QueuedNextTrip } from "@rida/shared";
import { Button, Text, callPhone, colors, radii, spacing, textPhone } from "@rida/mobile-shared";

/**
 * On the trip screen while a next trip is queued (rides/nextTrip.ts): what
 * comes after this trip, about when the driver reaches its pickup, Call and
 * Text to reach the rider straight away (the same helpers as a normal
 * trip's stop card), and "Give back" (the rider's request then searches
 * again). Call and Text show only when the server sent the rider's phone
 * (older servers don't).
 */
export function QueuedNextTripCard({ trip, onGiveBack }: { trip: QueuedNextTrip; onGiveBack: () => void }) {
  const minutes = Math.max(1, Math.round(trip.minutesToPickup));
  const who = trip.riderFirstName ?? "the rider";
  const phone = trip.riderPhone ?? null;
  return (
    <View style={styles.card} testID="queued-next-trip">
      <View
        style={styles.top}
        accessible
        accessibilityLabel={`${NEXT_TRIP_OFFER_TITLE}. ${queuedNextTripLine(trip)}. About ${minutes} minutes to the pickup.`}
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
      {phone ? (
        <View style={styles.actions}>
          <Button
            label="Call"
            icon="call-outline"
            variant="secondary"
            size="pill"
            accessibilityLabel={`Call ${who}`}
            onPress={() => void callPhone(phone, who)}
            testID="queued-next-trip-call"
          />
          <Button
            label="Text"
            icon="chatbox-outline"
            variant="secondary"
            size="pill"
            accessibilityLabel={`Text ${who}`}
            onPress={() => void textPhone(phone, who)}
            testID="queued-next-trip-text"
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing[3],
    padding: spacing[3],
    borderRadius: radii.md,
    backgroundColor: colors.amber50,
  },
  top: { flexDirection: "row", alignItems: "center", gap: spacing[3] },
  text: { flex: 1, gap: 2 },
  actions: { flexDirection: "row", gap: spacing[2], paddingLeft: 18 + spacing[3] },
});
