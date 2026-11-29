import { useEffect, useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  RIDER_CANCEL_NOTE_MAX,
  SCHEDULED_CANCEL_REASON_LABELS,
  SCHEDULED_STATE_LABELS,
  carWords,
  cloudinaryAvatar,
  freeCancelText,
  pickupWindowLabel,
  scheduleClock,
  scheduleDayOf,
  scheduleDayWord,
  scheduleWhen,
  scheduledCancelReasonsFor,
  seatsFilledLabel,
  seatsWord,
  type ScheduledBookingView,
  type ScheduledCancelReason,
} from "@rida/shared";
import {
  BottomSheet,
  BottomSheetTextInput,
  Button,
  Chip,
  FadeIn,
  PressableScale,
  StatusChip,
  Text,
  cancelScheduledRide,
  colors,
  formatCedis,
  myScheduledRideQueryKey,
  radii,
  sayImComing,
  scheduleErrorText,
  serverNow,
  spacing,
  typography,
} from "@rida/mobile-shared";
import { haptics } from "../../lib/haptics";

/** The cancel question's words: free, or a strike (rides/scheduled.ts). */
export function cancelQuestion(booking: Pick<ScheduledBookingView, "freeCancelUntil">, now: number): string {
  return now <= Date.parse(booking.freeCancelUntil)
    ? "Cancelling is free. Your seat goes to someone else."
    : "It's close to your ride, so this cancel counts as a strike. 2 strikes stop scheduling for 7 days.";
}

/**
 * The card's one time: when to be at the pickup (the driver's window once one
 * accepted, else the estimate), "Pickup 8:38 AM · Tomorrow"; with neither (an
 * older server), the arrive-by time.
 */
export function cardTimeLine(booking: Pick<ScheduledBookingView, "pickupWindow" | "pickupAround" | "arriveBy">, now: number): string {
  const pickup = booking.pickupWindow?.start ?? booking.pickupAround ?? null;
  const at = pickup ? Date.parse(pickup) : Date.parse(booking.arriveBy);
  const day = scheduleDayOf(at, now);
  return `${pickup ? "Pickup" : "Arrive by"} ${scheduleClock(at)}${day ? ` · ${scheduleDayWord(day)}` : ""}`;
}

/** The driver's photo (or a car mark until one is assigned). */
function DriverMark({ booking, size }: { booking: ScheduledBookingView; size: number }) {
  const [failed, setFailed] = useState(false);
  const round = { width: size, height: size, borderRadius: size / 2 };
  const photo = booking.driver?.photoUrl;
  return (
    <View style={[styles.mark, round]}>
      {photo && !failed ? (
        <Image source={{ uri: cloudinaryAvatar(photo, size) }} style={round} contentFit="cover" cachePolicy="memory-disk" transition={200} onError={() => setFailed(true)} />
      ) : booking.driver ? (
        <Text variant="title3" color="brand">
          {booking.driver.firstName.slice(0, 1).toUpperCase()}
        </Text>
      ) : (
        <Ionicons name="calendar" size={size * 0.45} color={colors.green700} />
      )}
    </View>
  );
}

/**
 * The rider's upcoming scheduled ride on Home, kept simple: when to be at the
 * pickup, from → to, and the driver (name and photo) once one accepted. A tap
 * opens ScheduledRideSheet with everything else.
 */
export function UpcomingRideCard({ booking, onPress }: { booking: ScheduledBookingView; onPress: () => void }) {
  const now = serverNow();
  const time = cardTimeLine(booking, now);
  const route = `${booking.pickupLabel} → ${booking.dropoffLabel}`;
  const who = booking.driver ? `${booking.driver.firstName} is your driver` : SCHEDULED_STATE_LABELS[booking.state];
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Scheduled ride. ${time}. ${route}. ${who}.`}
      accessibilityHint="Shows the details and Cancel"
      style={styles.card}
      testID="upcoming-scheduled-ride"
    >
      <DriverMark booking={booking} size={48} />
      <View style={styles.flex}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {time}
        </Text>
        <Text variant="subhead" color="secondary" numberOfLines={1}>
          {route}
        </Text>
        <Text variant="caption" color={booking.driver ? "brand" : "tertiary"} numberOfLines={1}>
          {who}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.ink3} />
    </PressableScale>
  );
}

function Detail({ icon, label, value, note }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string; note?: string | null }) {
  return (
    <View style={styles.detail}>
      <View style={styles.detailIcon}>
        <Ionicons name={icon} size={18} color={colors.green700} />
      </View>
      <View style={styles.flex}>
        <Text variant="caption" color="tertiary">
          {label}
        </Text>
        <Text variant="bodyStrong">{value}</Text>
        {note ? (
          <Text variant="caption" color="secondary">
            {note}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Cancelling a scheduled ride, in two steps like a live ride's
 * (CancelRideContent): "Cancel your 9:00 AM ride?" with free or strike, then
 * "Why are you cancelling?" (one chip required; "Other" adds an optional
 * note). The rule is unchanged; the reason is feedback only.
 */
export function ScheduledCancelContent({
  booking,
  now,
  cancelling,
  onKeep,
  onConfirm,
}: {
  booking: ScheduledBookingView;
  now: number;
  cancelling: boolean;
  onKeep: () => void;
  onConfirm: (reason: ScheduledCancelReason, note: string) => void;
}) {
  const [step, setStep] = useState<"confirm" | "reason">("confirm");
  const [reason, setReason] = useState<ScheduledCancelReason | null>(null);
  const [note, setNote] = useState("");
  if (step === "confirm") {
    return (
      <FadeIn key="confirm" style={styles.step}>
        <View style={styles.heading}>
          <Text variant="title2" accessibilityRole="header">
            {`Cancel your ${scheduleClock(booking.arriveBy)} ride?`}
          </Text>
          <Text variant="body" color="secondary">
            {cancelQuestion(booking, now)}
          </Text>
        </View>
        <View style={styles.stack}>
          <Button label="Keep my ride" onPress={onKeep} />
          <Button label="Cancel ride" variant="danger" onPress={() => setStep("reason")} />
        </View>
      </FadeIn>
    );
  }
  return (
    <FadeIn key="reason" style={styles.step}>
      <Text variant="title2" accessibilityRole="header">
        Why are you cancelling?
      </Text>
      <View style={styles.chips} accessibilityRole="radiogroup">
        {scheduledCancelReasonsFor(booking.driver !== null).map((value) => (
          <Chip
            key={value}
            kind="choice"
            label={SCHEDULED_CANCEL_REASON_LABELS[value]}
            selected={reason === value}
            onPress={() => setReason(value)}
            disabled={cancelling}
            accessibilityRole="radio"
            accessibilityState={{ checked: reason === value, disabled: cancelling }}
          />
        ))}
      </View>
      {reason === "OTHER" ? (
        <BottomSheetTextInput
          value={note}
          onChangeText={setNote}
          placeholder="Tell us more (optional)"
          placeholderTextColor={colors.ink3}
          maxLength={RIDER_CANCEL_NOTE_MAX}
          multiline
          editable={!cancelling}
          accessibilityLabel="Tell us more, optional"
          style={styles.note}
        />
      ) : null}
      <View style={styles.stack}>
        <Button
          label="Cancel ride"
          variant="danger"
          onPress={() => reason && onConfirm(reason, note)}
          disabled={!reason}
          loading={cancelling}
          accessibilityHint={reason ? undefined : "Pick a reason first"}
        />
        <Button label="Back" variant="text" onPress={() => setStep("confirm")} disabled={cancelling} />
      </View>
    </FadeIn>
  );
}

/**
 * Everything about the booking (the sheet's content): arrive-by, about when
 * pickup is (or the driver's window), seats and price, the car filling, the
 * driver and car once assigned, "I'm coming", until when cancelling is free,
 * and Cancel (which turns the sheet into ScheduledCancelContent).
 */
export function ScheduledRideDetails({
  booking,
  onTrack,
  onDone,
}: {
  booking: ScheduledBookingView;
  onTrack?: () => void;
  /** After a cancel (the sheet closes). */
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<"coming" | "cancel" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const now = serverNow();
  const state = booking.state;
  const confirmed = state === "CAR_CONFIRMED" || state === "DRIVER_ON_THE_WAY";
  const arriveBy = Date.parse(booking.arriveBy);
  const car = booking.driver ? carWords({ color: booking.driver.carColor, make: booking.driver.carMake, model: booking.driver.carModel }) : null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: myScheduledRideQueryKey });
  const freeUntil = Date.parse(booking.freeCancelUntil);

  async function coming() {
    setBusy("coming");
    try {
      await sayImComing(booking.id);
      haptics.success();
      await refresh();
    } catch (err) {
      Alert.alert("Couldn't let your driver know", scheduleErrorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function cancel(reason: ScheduledCancelReason, note: string) {
    setBusy("cancel");
    try {
      await cancelScheduledRide(booking.id, { reason, note });
      haptics.success();
      await refresh();
      onDone();
    } catch (err) {
      Alert.alert("Couldn't cancel", scheduleErrorText(err));
    } finally {
      setBusy(null);
    }
  }

  if (cancelling) {
    return <ScheduledCancelContent booking={booking} now={now} cancelling={busy === "cancel"} onKeep={() => setCancelling(false)} onConfirm={(r, n) => void cancel(r, n)} />;
  }

  const pickup = booking.pickupWindow
    ? { label: "Be ready", value: `${pickupWindowLabel({ start: Date.parse(booking.pickupWindow.start), end: Date.parse(booking.pickupWindow.end) })}`, note: `At ${booking.pickupLabel}` }
    : booking.pickupAround
      ? { label: "Pickup around", value: scheduleClock(booking.pickupAround), note: "We'll remind you 30 min before." }
      : null;

  return (
    <View style={styles.step}>
      <View style={styles.sheetHead}>
        <View style={styles.flex}>
          <Text variant="eyebrow" color="brand">
            Scheduled ride
          </Text>
          <Text variant="title2" accessibilityRole="header" numberOfLines={2}>
            {`${booking.pickupLabel} → ${booking.dropoffLabel}`}
          </Text>
        </View>
        <StatusChip label={SCHEDULED_STATE_LABELS[state]} tone={confirmed ? "brand" : "neutral"} icon={confirmed ? "checkmark-circle" : "time-outline"} />
      </View>

      <View style={styles.details}>
        <Detail icon="flag-outline" label="Arrive by" value={scheduleWhen(arriveBy, now)} />
        {pickup ? <Detail icon="time-outline" label={pickup.label} value={pickup.value} note={pickup.note} /> : null}
        <Detail
          icon="people-outline"
          label="Seats and price"
          value={`${seatsWord(booking.seats)} · ${formatCedis(booking.farePesewas)} cash`}
          note={seatsFilledLabel(booking.carSeatsTaken, booking.carSeats)}
        />
      </View>

      {booking.driver ? (
        <View style={styles.driver}>
          <DriverMark booking={booking} size={56} />
          <View style={styles.flex}>
            <Text variant="bodyStrong">{booking.driver.firstName}</Text>
            {car ? (
              <Text variant="subhead" color="secondary">
                {car}
              </Text>
            ) : null}
          </View>
          {booking.driver.plate ? (
            <View style={styles.plate}>
              <Text variant="bodyStrong" tabular>
                {booking.driver.plate}
              </Text>
            </View>
          ) : null}
        </View>
      ) : (
        <Text variant="subhead" color="secondary">
          We confirm your driver as the car fills.
        </Text>
      )}

      {booking.status === "BOOKED" ? (
        <View style={styles.free}>
          <Ionicons name={now <= freeUntil ? "checkmark-circle-outline" : "alert-circle-outline"} size={18} color={now <= freeUntil ? colors.green700 : colors.warning} />
          <Text variant="subhead" style={styles.flex}>
            {now <= freeUntil ? `${freeCancelText(freeUntil, now)}.` : "It's close to your ride: cancelling now counts as a strike."}
          </Text>
        </View>
      ) : null}

      <View style={styles.stack}>
        {state === "DRIVER_ON_THE_WAY" && onTrack ? <Button label="Track your driver" onPress={onTrack} /> : null}
        {confirmed && booking.status === "BOOKED" ? (
          booking.coming ? (
            <View style={styles.coming}>
              <Ionicons name="checkmark-circle" size={18} color={colors.green700} />
              <Text variant="subhead" style={styles.comingText}>
                Your driver knows you&apos;re coming
              </Text>
            </View>
          ) : (
            <Button label="I'm coming" variant="secondary" icon="walk-outline" loading={busy === "coming"} onPress={() => void coming()} />
          )
        ) : null}
        {booking.status === "BOOKED" ? <Button label="Cancel ride" variant="text" onPress={() => setCancelling(true)} /> : null}
      </View>
    </View>
  );
}

/** The details sheet over Home (modal: dims the map; a pull down or a tap outside closes it). */
export function ScheduledRideSheet({
  booking,
  visible,
  onDismiss,
  onTrack,
}: {
  booking: ScheduledBookingView | null;
  visible: boolean;
  onDismiss: () => void;
  onTrack?: () => void;
}) {
  // The booking went away (cancelled elsewhere, or became a trip): close.
  useEffect(() => {
    if (visible && !booking) onDismiss();
  }, [visible, booking, onDismiss]);
  return (
    <BottomSheet modal visible={visible && booking !== null} onDismiss={onDismiss} accessibilityLabel="Your scheduled ride">
      {booking ? <ScheduledRideDetails key={booking.id} booking={booking} onTrack={onTrack} onDone={onDismiss} /> : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[3],
    padding: spacing[4],
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  flex: { flex: 1 },
  mark: { backgroundColor: colors.green50, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  step: { gap: spacing[5] },
  heading: { gap: spacing[1] },
  stack: { gap: spacing[2] },
  sheetHead: { flexDirection: "row", alignItems: "flex-start", gap: spacing[3] },
  details: { gap: spacing[4], padding: spacing[4], borderRadius: radii.lg, backgroundColor: colors.surface2 },
  detail: { flexDirection: "row", alignItems: "flex-start", gap: spacing[3] },
  detailIcon: { width: 32, height: 32, borderRadius: radii.full, backgroundColor: colors.green50, alignItems: "center", justifyContent: "center" },
  driver: { flexDirection: "row", alignItems: "center", gap: spacing[3] },
  plate: { borderWidth: 1.5, borderColor: colors.ink, borderRadius: radii.sm, paddingHorizontal: spacing[2], paddingVertical: 2 },
  free: { flexDirection: "row", alignItems: "center", gap: spacing[2] },
  coming: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: spacing[2], paddingVertical: spacing[2] },
  comingText: { color: colors.green700 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing[2] },
  note: {
    minHeight: 72,
    maxHeight: 140,
    borderRadius: radii.md,
    backgroundColor: colors.surface2,
    padding: spacing[4],
    fontSize: typography.size.md,
    color: colors.ink,
    textAlignVertical: "top",
  },
});
