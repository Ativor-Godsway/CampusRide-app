import { useCallback, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Alert, AppState, Platform, Pressable, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, { Easing, ReduceMotion, cancelAnimation, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFonts } from "expo-font";
import { Ionicons } from "@expo/vector-icons";
import type { WrappedShareLinks, WrappedSlide, WrappedTimeType } from "@rida/shared";
import { haptics } from "@rida/mobile-shared";
import { openWrappedImage, shareWrapped } from "../../lib/wrapped";
import { WRAPPED_FONT, wrappedFontFile } from "./art";
import { BUILD_UP_MS, Slide } from "./slides";

/**
 * The Wrapped story player, like a social app's stories: progress bars at the
 * top, tap the right side for the next slide and the left for the one before,
 * hold to pause, swipe down to close. Each slide moves on by itself after
 * SLIDE_MS (the rider type slide after its build-up too); the last one waits
 * for "Share my Wrapped" or "Watch again". With a screen reader on nothing
 * moves by itself: swipe up/down (adjustable) for next/back.
 */

export const SLIDE_MS = 6000;

export function slideDuration(slide: WrappedSlide): number {
  if (slide.kind === "riderType") return BUILD_UP_MS + SLIDE_MS;
  if (slide.kind === "money" || slide.kind === "places" || slide.kind === "route") return SLIDE_MS + 1000;
  return SLIDE_MS;
}

function Bar({ state, progress }: { state: "done" | "now" | "later"; progress: SharedValue<number> }) {
  const fill = useAnimatedStyle(() => ({ width: `${(state === "done" ? 1 : state === "now" ? progress.value : 0) * 100}%` }));
  return (
    <View style={styles.bar}>
      <Animated.View style={[styles.barFill, fill]} />
    </View>
  );
}

export interface StoryPlayerProps {
  slides: WrappedSlide[];
  timeType: WrappedTimeType;
  share: WrappedShareLinks | null;
  firstName: string;
  onClose: () => void;
  /** First slide shown (screenshots). */
  start?: number;
  /** No auto-advance (screenshots). */
  still?: boolean;
}

export function StoryPlayer({ slides, timeType, share, firstName, onClose, start = 0, still = false }: StoryPlayerProps) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [fontLoaded] = useFonts({ [WRAPPED_FONT]: wrappedFontFile });
  const [index, setIndex] = useState(Math.min(Math.max(0, start), slides.length - 1));
  const [run, setRun] = useState(0);
  const [held, setHeld] = useState(false);
  const [away, setAway] = useState(false);
  const [screenReader, setScreenReader] = useState(false);
  const [sharing, setSharing] = useState(false);
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  const slide = slides[index]!;
  const last = index === slides.length - 1;
  const paused = held || away || sharing;

  useEffect(() => {
    void AccessibilityInfo.isScreenReaderEnabled().then(setScreenReader, () => undefined);
    const sr = AccessibilityInfo.addEventListener("screenReaderChanged", setScreenReader);
    const app = AppState.addEventListener("change", (s) => setAway(s !== "active"));
    return () => {
      sr.remove();
      app.remove();
    };
  }, []);

  const next = useCallback(() => setIndex((i) => Math.min(i + 1, slides.length - 1)), [slides.length]);
  const back = useCallback(() => {
    setIndex((i) => Math.max(0, i - 1));
    // Back on the first slide starts it again.
    setRun((r) => r + 1);
  }, []);

  // The clock: the bar fills while a timer waits to move on. Pausing keeps
  // what has run so far; a new slide (or the same one again) starts at 0.
  const key = `${index}:${run}`;
  const keyRef = useRef("");
  const elapsed = useRef(0);
  useEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      elapsed.current = 0;
      cancelAnimation(progress);
      progress.value = 0;
    }
    if (paused || still) {
      cancelAnimation(progress);
      return;
    }
    const remaining = Math.max(0, slideDuration(slide) - elapsed.current);
    const startedAt = Date.now();
    progress.value = withTiming(1, { duration: remaining, easing: Easing.linear, reduceMotion: ReduceMotion.Never });
    const timer = last || screenReader ? null : setTimeout(next, remaining);
    return () => {
      if (timer) clearTimeout(timer);
      elapsed.current += Date.now() - startedAt;
    };
  }, [key, paused, still, last, screenReader, slide, next, progress]);

  const onTap = useCallback(
    (x: number) => {
      haptics.selection();
      if (x < width * 0.3) back();
      else next();
    },
    [back, next, width],
  );

  const tap = Gesture.Tap()
    .runOnJS(true)
    .maxDuration(250)
    .enabled(!last)
    .onEnd((e, success) => {
      if (success) onTap(e.x);
    });
  const hold = Gesture.LongPress()
    .runOnJS(true)
    .minDuration(220)
    .enabled(!last)
    .onStart(() => setHeld(true))
    .onFinalize(() => setHeld(false));
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY(18)
    .failOffsetX([-30, 30])
    .onStart(() => setHeld(true))
    .onUpdate((e) => {
      drag.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 140 || e.velocityY > 900) onClose();
      else drag.value = withSpring(0);
    })
    .onFinalize(() => setHeld(false));
  const gesture = Gesture.Race(pan, Gesture.Exclusive(hold, tap));

  const dragged = useAnimatedStyle(() => ({
    transform: [{ translateY: drag.value }, { scale: 1 - Math.min(drag.value, 400) / 2400 }],
    borderRadius: Math.min(drag.value / 3, 28),
  }));

  const doShare = async () => {
    if (!share || sharing) return;
    haptics.impactLight();
    setSharing(true);
    const ok = await shareWrapped(share, firstName);
    setSharing(false);
    if (!ok) Alert.alert("Couldn't share", "We couldn't get your card. Check your connection and try again.");
  };
  const replay = () => {
    haptics.selection();
    setIndex(0);
    setRun((r) => r + 1);
  };

  return (
    <Animated.View style={[styles.root, dragged]}>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.root}
          accessible={!last}
          accessibilityRole="adjustable"
          accessibilityLabel={`Slide ${index + 1} of ${slides.length}`}
          accessibilityActions={[{ name: "increment", label: "Next" }, { name: "decrement", label: "Back" }]}
          onAccessibilityAction={(e) => (e.nativeEvent.actionName === "increment" ? next() : back())}
        >
          <Slide
            key={key}
            slide={slide}
            timeType={timeType}
            topInset={insets.top + 30}
            bottomInset={insets.bottom}
            displayFont={fontLoaded}
            onShare={share ? () => void doShare() : undefined}
            onReplay={replay}
            onOpenImage={share && Platform.OS === "android" ? () => openWrappedImage(share) : undefined}
            sharing={sharing}
          />
        </View>
      </GestureDetector>

      <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
        <View style={styles.bars} pointerEvents="none">
          {slides.map((s, i) => (
            <Bar key={`${s.kind}-${i}`} state={i < index ? "done" : i === index ? "now" : "later"} progress={progress} />
          ))}
        </View>
        <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close Wrapped" hitSlop={12} style={styles.close}>
          <Ionicons name="close" size={26} color="#FFFFFF" />
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: "hidden", backgroundColor: "#0E0A24" },
  top: { position: "absolute", top: 0, left: 0, right: 0, paddingHorizontal: 12 },
  bars: { flexDirection: "row", gap: 4 },
  bar: { flex: 1, height: 3.5, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.32)", overflow: "hidden" },
  barFill: { height: "100%", backgroundColor: "#FFFFFF", borderRadius: 2 },
  close: { alignSelf: "flex-end", marginTop: 8, width: 40, height: 40, alignItems: "center", justifyContent: "center" },
});
