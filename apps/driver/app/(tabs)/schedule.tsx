import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { driverScheduleDays, type ScheduleDay } from "@rida/shared";
import { EmptyState, FadeIn, Screen, SegmentedControl, Text, colors, spacing } from "@rida/mobile-shared";
import { ScheduledCarCard } from "../../components/schedule/ScheduledCarCard";
import { useDriverSchedule } from "../../lib/schedule";

/** "Today · 3": a day's tab with how many trips and cars it holds (no count while loading). */
export function dayTabLabel(day: ScheduleDay, count: number | null): string {
  const word = day === "today" ? "Today" : "Tomorrow";
  return count === null ? word : `${word} · ${count}`;
}

/**
 * Schedule (rides/scheduled.ts), one day at a time behind a Today / Tomorrow
 * switch, each with its count. TODAY: "My scheduled trips" (time, area →
 * destination, seats, fare, Leave by) and "Open scheduled cars" by time to
 * accept, including a car this driver gave back ("Take it back"). TOMORROW:
 * what riders booked for tomorrow, for planning; those cars open to drivers
 * on the day, exactly like today's. A scheduled trip starts by itself at its
 * leave-by time and opens like any trip.
 */
export default function ScheduleScreen() {
  const schedule = useDriverSchedule();
  const data = schedule.data;
  const days = data ? driverScheduleDays(data) : null;
  const [day, setDay] = useState<ScheduleDay>("today");
  const todayCount = days ? days.today.mine.length + days.today.open.length : null;
  const tomorrowCount = days ? days.tomorrow.length : null;

  return (
    <Screen edges={["top"]} noPadding style={styles.screen}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={schedule.isRefetching} onRefresh={() => void schedule.refetch()} />}
      >
        <Text variant="title2" accessibilityRole="header">
          Schedule
        </Text>
        <Text variant="subhead" color="secondary">
          Trips riders booked ahead. Accept one and it&apos;s yours: we tell you when to leave.
        </Text>

        <SegmentedControl
          accessibilityLabel="Scheduled trips for"
          value={day}
          onChange={setDay}
          options={[
            { value: "today", label: dayTabLabel("today", todayCount) },
            { value: "tomorrow", label: dayTabLabel("tomorrow", tomorrowCount) },
          ]}
        />

        {day === "today" ? (
          <>
            <Text variant="eyebrow" color="secondary" style={styles.section}>
              My scheduled trips
            </Text>
            {days && days.today.mine.length === 0 ? (
              <Text variant="body" color="secondary">
                None yet.
              </Text>
            ) : null}
            {days?.today.mine.map((car, i) => (
              <FadeIn key={car.carId} delay={i * 60}>
                <ScheduledCarCard car={car} source="SCHEDULE" />
              </FadeIn>
            ))}

            <Text variant="eyebrow" color="secondary" style={styles.section}>
              Open scheduled cars
            </Text>
            {data && !data.online ? (
              <Text variant="subhead" color="warning">
                Go online to accept scheduled trips.
              </Text>
            ) : null}
            {days && days.today.open.length === 0 ? (
              <View style={styles.empty}>
                <EmptyState title="No open scheduled cars" message="Cars appear here when riders book ahead and a car fills." />
              </View>
            ) : null}
            {days?.today.open.map((car, i) => (
              <FadeIn key={car.carId} delay={i * 60}>
                <ScheduledCarCard car={car} source="SCHEDULE" />
              </FadeIn>
            ))}
          </>
        ) : (
          <>
            <Text variant="subhead" color="secondary" style={styles.section}>
              Booked so far, to help you plan. They open to drivers tomorrow, the same way as today&apos;s.
            </Text>
            {days && days.tomorrow.length === 0 ? (
              <View style={styles.empty}>
                <EmptyState title="Nothing booked for tomorrow yet" message="Tomorrow's bookings show here as riders make them." />
              </View>
            ) : null}
            {days?.tomorrow.map((car, i) => (
              <FadeIn key={car.carId} delay={i * 60}>
                <ScheduledCarCard car={car} source="SCHEDULE" planning={!car.mine && !car.canAccept} />
              </FadeIn>
            ))}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: colors.surface },
  content: { padding: spacing.gutter, gap: spacing[3], paddingBottom: spacing[8] },
  section: { marginTop: spacing[2] },
  empty: { paddingVertical: spacing[4] },
});
