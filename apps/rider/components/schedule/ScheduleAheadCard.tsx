import { useState } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Svg, { Circle, Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { SHARED_FROM_PESEWAS, formatCedis } from "@rida/shared";
import { PressableScale, Text, colors, radii, spacing } from "@rida/mobile-shared";

export const SCHEDULE_AHEAD_TITLE = "Schedule ahead";
export const SCHEDULE_AHEAD_LINE = "Book ahead for faster pickup. Join a car before it arrives.";

/**
 * Home's way into Schedule mode (under "Where to?"): where to → the time →
 * confirm. A rich CampusRide-green card: a soft diagonal gradient (green-500
 * to green-700) with a light glow in the corner, a calendar mark on a glass
 * tile, the title and one line in white, and a white "Schedule" pill. The
 * whole card is the button. Drawn with react-native-svg (already in the
 * app), so no new native code.
 */
export function ScheduleAheadCard({ onPress }: { onPress: () => void }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (!size || size.width !== width || size.height !== height) setSize({ width, height });
  };
  return (
    <PressableScale
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${SCHEDULE_AHEAD_TITLE}. ${SCHEDULE_AHEAD_LINE}`}
      accessibilityHint="Pick where to, then the time"
      style={styles.card}
      testID="schedule-ahead"
    >
      <View style={StyleSheet.absoluteFill} onLayout={onLayout} pointerEvents="none">
        {size ? (
          <Svg width={size.width} height={size.height}>
            <Defs>
              <LinearGradient id="scheduleAheadFill" x1="0" y1="0" x2="1" y2="1">
                <Stop offset="0" stopColor={colors.green500} />
                <Stop offset="1" stopColor={colors.green700} />
              </LinearGradient>
              <RadialGradient id="scheduleAheadGlow" cx="50%" cy="50%" r="50%">
                <Stop offset="0" stopColor={colors.greenOnDark} stopOpacity="0.45" />
                <Stop offset="1" stopColor={colors.greenOnDark} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width={size.width} height={size.height} fill="url(#scheduleAheadFill)" />
            <Circle cx={size.width - 24} cy={8} r={size.height * 0.9} fill="url(#scheduleAheadGlow)" />
          </Svg>
        ) : null}
      </View>
      <View style={styles.row}>
        <View style={styles.icon}>
          <Ionicons name="calendar" size={22} color={colors.onBrand} />
        </View>
        <View style={styles.text}>
          <Text variant="title3" color="onBrand">
            {SCHEDULE_AHEAD_TITLE}
          </Text>
          <Text variant="subhead" style={styles.line}>
            {SCHEDULE_AHEAD_LINE}
          </Text>
        </View>
      </View>
      <View style={styles.footer}>
        <View style={styles.hint}>
          <Ionicons name="time-outline" size={14} color={colors.green100} />
          <Text variant="caption" style={styles.hintText}>
            {`From ${formatCedis(SHARED_FROM_PESEWAS)} shared`}
          </Text>
        </View>
        <View style={styles.button}>
          <Text variant="subhead" style={styles.buttonText}>
            Schedule
          </Text>
          <Ionicons name="arrow-forward" size={16} color={colors.green700} />
        </View>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii.xl,
    overflow: "hidden",
    padding: spacing[5],
    gap: spacing[4],
    // Shown until the gradient has measured itself (one frame).
    backgroundColor: colors.green500,
  },
  row: { flexDirection: "row", alignItems: "center", gap: spacing[3] },
  icon: {
    width: 48,
    height: 48,
    borderRadius: radii.md,
    backgroundColor: "rgba(255,255,255,0.16)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.24)",
    alignItems: "center",
    justifyContent: "center",
  },
  text: { flex: 1, gap: 2 },
  line: { color: colors.green50 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing[3] },
  hint: { flexDirection: "row", alignItems: "center", gap: spacing[1], flexShrink: 1 },
  hintText: { color: colors.green100 },
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[1],
    backgroundColor: colors.surface,
    borderRadius: radii.full,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[2],
  },
  buttonText: { color: colors.green700, fontWeight: "700" },
});
