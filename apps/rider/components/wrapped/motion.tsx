import { useEffect, useMemo, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Image } from "expo-image";
import type { WrappedArt } from "@rida/shared";
import { wrappedArt } from "./art";

/**
 * Wrapped's moving parts. All Reanimated (UI thread), and all still when the
 * phone's Reduce Motion is on: things are simply there.
 */

export interface Gradient {
  from: string;
  to: string;
}

/**
 * A bold diagonal gradient (react-native-svg: expo-linear-gradient isn't in
 * the store build) with slow drifting circles of light. Colour layers stand
 * in for blur (expo-blur isn't in the build either).
 */
export function Backdrop({ colors, id }: { colors: Gradient; id: string }) {
  const reduce = useReducedMotion();
  const drift = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    drift.value = withRepeat(withTiming(1, { duration: 9000, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [drift, reduce]);
  const a = useAnimatedStyle(() => ({ transform: [{ translateX: drift.value * 40 }, { translateY: drift.value * -30 }] }));
  const b = useAnimatedStyle(() => ({ transform: [{ translateX: drift.value * -50 }, { translateY: drift.value * 36 }] }));
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={`g-${id}`} x1="0" y1="0" x2="0.6" y2="1">
            <Stop offset="0" stopColor={colors.from} />
            <Stop offset="1" stopColor={colors.to} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#g-${id})`} />
      </Svg>
      <Animated.View style={[styles.blob, styles.blobA, a]} />
      <Animated.View style={[styles.blob, styles.blobB, b]} />
      <View style={[styles.blob, styles.blobC]} />
    </View>
  );
}

/** Fades and rises into place after `delay` ms. */
export function Rise({ delay = 0, distance = 28, children, style }: { delay?: number; distance?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const t = useSharedValue(reduce ? 1 : 0);
  useEffect(() => {
    if (reduce) return;
    t.value = withDelay(delay, withTiming(1, { duration: 650, easing: Easing.out(Easing.cubic) }));
  }, [delay, reduce, t]);
  const animated = useAnimatedStyle(() => ({ opacity: t.value, transform: [{ translateY: (1 - t.value) * distance }] }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

/** The slide's 3D art: pops in with a spring, then floats gently. */
export function Art({ name, size, delay = 0, style }: { name: WrappedArt; size: number; delay?: number; style?: StyleProp<ViewStyle> }) {
  const reduce = useReducedMotion();
  const scale = useSharedValue(reduce ? 1 : 0.4);
  const float = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    scale.value = withDelay(delay, withSpring(1, { damping: 11, stiffness: 120, mass: 0.9 }));
    float.value = withDelay(delay + 600, withRepeat(withTiming(1, { duration: 2400, easing: Easing.inOut(Easing.sin) }), -1, true));
  }, [delay, float, reduce, scale]);
  const animated = useAnimatedStyle(() => ({
    opacity: Math.min(1, scale.value * 1.6),
    transform: [{ translateY: -10 * float.value }, { scale: scale.value }, { rotate: `${(float.value - 0.5) * 4}deg` }],
  }));
  return (
    <Animated.View style={[{ width: size, height: size }, style, animated]}>
      <Image source={wrappedArt[name]} style={{ width: size, height: size }} contentFit="contain" accessible={false} />
    </Animated.View>
  );
}

/** A little pulsing glow: "something is coming". */
export function Pulse({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    t.value = withRepeat(withSequence(withTiming(1, { duration: 500 }), withTiming(0, { duration: 500 })), -1);
  }, [reduce, t]);
  const animated = useAnimatedStyle(() => ({ opacity: 0.55 + 0.45 * t.value, transform: [{ scale: 1 + 0.04 * t.value }] }));
  return <Animated.View style={animated}>{children}</Animated.View>;
}

const CONFETTI_COLORS = ["#FFFFFF", "#FFD54A", "#FF6FA8", "#7CF2C8", "#8FB8FF", "#FFA94D"];

function ConfettiPiece({ angle, speed, spin, color, delay, wide }: { angle: number; speed: number; spin: number; color: string; delay: number; wide: boolean }) {
  const t = useSharedValue(0);
  useEffect(() => {
    t.value = withDelay(delay, withTiming(1, { duration: 2600, easing: Easing.out(Easing.quad) }));
  }, [delay, t]);
  const animated = useAnimatedStyle(() => {
    const x = Math.cos(angle) * speed * t.value;
    // Up and out, then gravity pulls it down past where it started.
    const y = Math.sin(angle) * speed * t.value + 900 * t.value * t.value;
    return {
      opacity: t.value === 0 ? 0 : 1 - Math.max(0, t.value - 0.75) * 4,
      transform: [{ translateX: x }, { translateY: y }, { rotate: `${spin * t.value}deg` }],
    };
  });
  return <Animated.View style={[styles.piece, wide && styles.pieceWide, { backgroundColor: color }, animated]} />;
}

/** A burst of confetti from the middle of the screen. Nothing with Reduce Motion. */
export function Confetti({ count = 46, top = "38%" }: { count?: number; top?: `${number}%` }) {
  const reduce = useReducedMotion();
  const pieces = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        // Mostly upwards: between -170° and -10°.
        angle: (-170 + Math.random() * 160) * (Math.PI / 180),
        speed: 260 + Math.random() * 420,
        spin: (Math.random() - 0.5) * 1080,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length]!,
        delay: Math.random() * 120,
        wide: i % 3 === 0,
      })),
    [count],
  );
  if (reduce) return null;
  return (
    <View style={[styles.burst, { top }]} pointerEvents="none">
      {pieces.map((p, i) => (
        <ConfettiPiece key={i} {...p} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  blob: { position: "absolute", borderRadius: 999 },
  blobA: { width: 420, height: 420, top: -120, left: -160, backgroundColor: "rgba(255,255,255,0.10)" },
  blobB: { width: 360, height: 360, bottom: -100, right: -140, backgroundColor: "rgba(255,255,255,0.08)" },
  blobC: { width: 260, height: 260, top: "42%", right: -150, backgroundColor: "rgba(0,0,0,0.08)" },
  burst: { position: "absolute", left: "50%", width: 0, height: 0 },
  piece: { position: "absolute", width: 8, height: 14, borderRadius: 2 },
  pieceWide: { width: 14, height: 8 },
});
