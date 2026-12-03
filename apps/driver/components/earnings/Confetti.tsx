import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { colors, useReduceMotion } from "@rida/mobile-shared";

const PIECES = 28;
const COLOURS = [colors.green500, colors.amber400, colors.greenOnDark, colors.green700, colors.red600];
const FALL_MS = 1600;

/**
 * A short burst of confetti over its parent (a new bonus tier). Pure
 * React Native Animated (native driver), no extra package. Nothing shows
 * when the phone asks for reduced motion.
 */
export function Confetti({ run, height = 220 }: { run: number; height?: number }) {
  const reduceMotion = useReduceMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const pieces = useMemo(
    () =>
      Array.from({ length: PIECES }, (_, i) => ({
        left: `${(i * 37) % 100}%` as const,
        drift: ((i * 53) % 60) - 30,
        delay: (i * 29) % 300,
        size: 6 + ((i * 7) % 5),
        color: COLOURS[i % COLOURS.length]!,
        spin: (i % 2 === 0 ? 1 : -1) * (180 + ((i * 41) % 360)),
      })),
    [],
  );

  useEffect(() => {
    if (!run || reduceMotion) return;
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: FALL_MS, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [run, reduceMotion, progress]);

  if (!run || reduceMotion) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {pieces.map((p, i) => {
        const start = p.delay / (FALL_MS + 300);
        const local = progress.interpolate({ inputRange: [0, start, 1], outputRange: [0, 0, 1], extrapolate: "clamp" });
        return (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              top: -12,
              left: p.left,
              width: p.size,
              height: p.size * 1.6,
              borderRadius: 2,
              backgroundColor: p.color,
              opacity: local.interpolate({ inputRange: [0, 0.05, 0.85, 1], outputRange: [0, 1, 1, 0] }),
              transform: [
                { translateY: local.interpolate({ inputRange: [0, 1], outputRange: [0, height] }) },
                { translateX: local.interpolate({ inputRange: [0, 1], outputRange: [0, p.drift] }) },
                { rotate: local.interpolate({ inputRange: [0, 1], outputRange: ["0deg", `${p.spin}deg`] }) },
              ],
            }}
          />
        );
      })}
    </View>
  );
}
