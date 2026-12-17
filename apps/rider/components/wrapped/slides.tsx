import { useEffect, useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type TextStyle } from "react-native";
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Circle, Path } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { formatCedis, spokenCedis, type WrappedSlide, type WrappedTimeType } from "@rida/shared";
import { fonts, haptics, useCountUp } from "@rida/mobile-shared";
import { WRAPPED_FONT } from "./art";
import { Art, Backdrop, Confetti, Pulse, Rise, type Gradient } from "./motion";

/**
 * One Wrapped slide, drawn from its WrappedSlide (@rida/shared
 * wrapped/slides.ts has every word). A slide is mounted when it comes on
 * screen, so its animations start from the top each time.
 */

const WHITE = "#FFFFFF";

/** Each slide's colours (the rider type slide uses its type's). */
const COLORS: Record<Exclude<WrappedSlide["kind"], "time" | "riderType">, Gradient> = {
  intro: { from: "#2B0A7A", to: "#E0177A" },
  riderNumber: { from: "#0F1550", to: "#B9860B" },
  money: { from: "#04502F", to: "#17B26A" },
  tried: { from: "#21105E", to: "#6D3BE8" },
  places: { from: "#C2261C", to: "#FF8A1F" },
  route: { from: "#003C8F", to: "#13B5C8" },
  walking: { from: "#0B5C4B", to: "#9BE15D" },
  top100: { from: "#5B3A00", to: "#F2B705" },
  thanks: { from: "#7A1257", to: "#F0567B" },
  outro: { from: "#16063D", to: "#5A1FD1" },
};

const TIME_COLORS: Record<WrappedTimeType, Gradient> = {
  EARLY_BIRD: { from: "#F2672E", to: "#FFC94A" },
  MIDDAY_RUSHER: { from: "#E6A100", to: "#FF6A3D" },
  AFTERNOON_HUSTLER: { from: "#D6336C", to: "#7B2FF7" },
  LATE_BLOOMER: { from: "#0B0A3A", to: "#4B2BB5" },
};

export interface SlideProps {
  slide: WrappedSlide;
  timeType: WrappedTimeType;
  /** Top space for the progress bars. */
  topInset: number;
  bottomInset: number;
  displayFont: boolean;
  onShare?: () => void;
  onReplay?: () => void;
  onOpenImage?: () => void;
  sharing?: boolean;
}

export function slideColors(slide: WrappedSlide, timeType: WrappedTimeType): Gradient {
  if (slide.kind === "riderType") return slide.palette;
  if (slide.kind === "time") return TIME_COLORS[timeType];
  return COLORS[slide.kind];
}

/** Big display type (Bricolage Grotesque once loaded, Figtree ExtraBold until then). */
function Display({ children, size, style, lines, display }: { children: ReactNode; size: number; style?: TextStyle; lines?: number; display: boolean }) {
  return (
    <Text
      style={[{ fontFamily: display ? WRAPPED_FONT : fonts.extrabold, fontSize: size, lineHeight: size * 1.02, color: WHITE, letterSpacing: -0.5 }, style]}
      numberOfLines={lines}
      adjustsFontSizeToFit={lines !== undefined}
      minimumFontScale={0.6}
      maxFontSizeMultiplier={1.15}
    >
      {children}
    </Text>
  );
}

function Body({ children, style }: { children: ReactNode; style?: TextStyle }) {
  return (
    <Text style={[styles.body, style]} maxFontSizeMultiplier={1.3}>
      {children}
    </Text>
  );
}

function Kicker({ children }: { children: ReactNode }) {
  return (
    <Text style={styles.kicker} maxFontSizeMultiplier={1.2}>
      {children}
    </Text>
  );
}

function Frame({ props, children, center = false }: { props: SlideProps; children: ReactNode; center?: boolean }) {
  const { slide, timeType, topInset, bottomInset } = props;
  return (
    <View style={styles.fill}>
      <Backdrop colors={slideColors(slide, timeType)} id={slide.kind} />
      <View style={[styles.content, { paddingTop: topInset + 24, paddingBottom: bottomInset + 32 }, center && styles.center]}>{children}</View>
    </View>
  );
}

// ─── The slides ─────────────────────────────────────────────────────────────

function Intro(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "intro" }> }) {
  const { width } = useWindowDimensions();
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>CampusRide Wrapped</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name="hero-car" size={Math.min(width - 24, 380)} delay={150} />
      </View>
      <Rise delay={500}>
        <Display size={52} lines={2} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={800}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

function RiderNumber(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "riderNumber" }> }) {
  const n = useCountUp(p.slide.number, 1400);
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>Where it started</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name="pioneer-medal" size={260} delay={100} />
      </View>
      <Rise delay={350}>
        <Display size={84} lines={1} display={p.displayFont} style={styles.tabular}>
          {`#${n.toLocaleString("en-US")}`}
        </Display>
      </Rise>
      <Rise delay={650}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

function Money(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "money" }> }) {
  const rides = useCountUp(p.slide.rides, 1300);
  const spent = useCountUp(p.slide.spentPesewas, 1700);
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>Your semester</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name="money-stack" size={250} delay={100} />
      </View>
      <View accessible accessibilityLabel={`${p.slide.rides} rides, ${spokenCedis(p.slide.spentPesewas)}`}>
        <Rise delay={300} style={styles.statRow}>
          <Display size={92} display={p.displayFont} style={styles.tabular}>
            {String(rides)}
          </Display>
          <Text style={styles.statUnit}>{p.slide.rides === 1 ? "ride" : "rides"}</Text>
        </Rise>
        <Rise delay={600} style={styles.statRow}>
          <Display size={64} lines={1} display={p.displayFont} style={styles.tabular}>
            {formatCedis(spent)}
          </Display>
        </Rise>
      </View>
      <Rise delay={900}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

function Tried(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "tried" }> }) {
  return (
    <Frame props={p}>
      <View style={styles.artArea}>
        <Art name="hourglass" size={280} />
      </View>
      <Rise delay={300}>
        <Display size={52} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={650}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

/** Steps for 1st, 2nd and 3rd, drawn 2-1-3 like a real podium; the names land on them. */
function Places(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "places" }> }) {
  const places = p.slide.places;
  const order = places.length >= 3 ? [1, 0, 2] : places.length === 2 ? [1, 0] : [0];
  const heights = [190, 140, 105];
  const reduce = useReducedMotion();
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>Where you went most</Kicker>
      </Rise>
      <View style={styles.podiumArt}>
        <Art name="podium" size={170} />
      </View>
      <Rise delay={150}>
        <Display size={40} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <View style={[styles.steps, places.length === 1 && styles.stepsSingle]} accessible accessibilityLabel={places.map((pl, i) => `${i + 1}: ${pl.name}, ${pl.count} times`).join(". ")}>
        {order.map((rank) => {
          const place = places[rank]!;
          return (
            <View key={rank} style={styles.stepColumn}>
              <Rise delay={reduce ? 0 : 500 + (2 - rank) * 350} distance={-160}>
                <Text style={styles.stepName} numberOfLines={3} maxFontSizeMultiplier={1.2}>
                  {place.name}
                </Text>
              </Rise>
              <Rise delay={250 + rank * 120} distance={60}>
                <View style={[styles.step, { height: heights[rank] }, rank === 0 && styles.stepFirst]}>
                  <Display size={rank === 0 ? 56 : 44} display={p.displayFont}>
                    {String(rank + 1)}
                  </Display>
                  <Text style={styles.stepCount}>{`${place.count}×`}</Text>
                </View>
              </Rise>
            </View>
          );
        })}
      </View>
    </Frame>
  );
}

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** A dotted road from pickup to drop-off, dots marching along it. */
function RouteLine() {
  const reduce = useReducedMotion();
  const offset = useSharedValue(0);
  useEffect(() => {
    if (reduce) return;
    offset.value = withRepeat(withTiming(-28, { duration: 900, easing: Easing.linear }), -1);
  }, [offset, reduce]);
  const animatedProps = useAnimatedProps(() => ({ strokeDashoffset: offset.value }));
  return (
    <Svg width="100%" height={150} viewBox="0 0 320 150">
      <AnimatedPath
        d="M 30 120 C 110 120, 90 30, 170 40 S 260 110, 290 30"
        stroke={WHITE}
        strokeWidth={6}
        strokeLinecap="round"
        strokeDasharray="2 12"
        fill="none"
        animatedProps={animatedProps}
      />
      <Circle cx={30} cy={120} r={11} fill={WHITE} />
      <Circle cx={30} cy={120} r={5} fill="#003C8F" />
      <Circle cx={290} cy={30} r={13} fill="#FFD54A" stroke={WHITE} strokeWidth={4} />
    </Svg>
  );
}

function Route(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "route" }> }) {
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>{p.slide.title}</Kicker>
      </Rise>
      <View style={styles.routeArt}>
        <Art name="route-map" size={210} />
      </View>
      <Rise delay={250}>
        <RouteLine />
      </Rise>
      <View accessible accessibilityLabel={p.slide.body}>
        <Rise delay={450}>
          <Text style={styles.routeLabel}>From</Text>
          <Display size={38} display={p.displayFont}>
            {p.slide.from}
          </Display>
        </Rise>
        <Rise delay={750} style={styles.routeTo}>
          <Text style={styles.routeLabel}>To</Text>
          <Display size={38} display={p.displayFont}>
            {p.slide.to}
          </Display>
        </Rise>
        <Rise delay={1050}>
          <Body style={styles.lead}>{`${p.slide.times[0]!.toUpperCase()}${p.slide.times.slice(1)}. Your most-travelled road.`}</Body>
        </Rise>
      </View>
    </Frame>
  );
}

function Time(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "time" }> }) {
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>Your time of day</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name={p.slide.art} size={300} delay={100} />
      </View>
      <Rise delay={400}>
        <Display size={60} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={700}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

/** How long "And your rider type is..." holds before the reveal. */
export const BUILD_UP_MS = 1500;

function RiderType(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "riderType" }> }) {
  const reduce = useReducedMotion();
  const [revealed, setRevealed] = useState(reduce);
  useEffect(() => {
    if (revealed) {
      haptics.success();
      return;
    }
    const timer = setTimeout(() => setRevealed(true), BUILD_UP_MS);
    return () => clearTimeout(timer);
  }, [revealed]);

  if (!revealed) {
    return (
      <Frame props={{ ...p, slide: { ...p.slide, palette: { ...p.slide.palette, from: "#0E0A24", to: p.slide.palette.from } } }} center>
        <Pulse>
          <Display size={44} display={p.displayFont} style={styles.centerText}>
            {p.slide.buildUp}
          </Display>
        </Pulse>
      </Frame>
    );
  }
  return (
    <Frame props={p}>
      <Confetti />
      <Rise>
        <Kicker>Your rider type</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name={p.slide.art} size={300} />
      </View>
      <Rise delay={200}>
        <Display size={62} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={500}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
      {p.slide.pill ? (
        <Rise delay={800} style={styles.pillRow}>
          <View style={styles.pill}>
            <Text style={styles.pillText}>{p.slide.pill}</Text>
          </View>
        </Rise>
      ) : null}
    </Frame>
  );
}

function Walking(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "walking" }> }) {
  return (
    <Frame props={p}>
      <Rise>
        <Kicker>Your legs say thanks</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name="sneakers" size={290} />
      </View>
      <Rise delay={300}>
        <Display size={50} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={650}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

function Top100(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "top100" }> }) {
  const rank = p.slide.rank;
  const shown = useCountUp(rank, 900);
  useEffect(() => haptics.success(), []);
  return (
    <Frame props={p}>
      {p.slide.legend ? <Confetti count={36} top="30%" /> : null}
      <Rise>
        <Kicker>Top 100</Kicker>
      </Rise>
      <View style={styles.artArea}>
        <Art name="trophy" size={250} />
      </View>
      <Rise delay={250}>
        <Display size={110} display={p.displayFont} style={styles.tabular}>
          {`#${shown || rank}`}
        </Display>
      </Rise>
      <Rise delay={550}>
        <Body style={styles.lead}>{`${p.slide.title} ${p.slide.body}`}</Body>
      </Rise>
      {p.slide.legend ? (
        <Rise delay={900} style={styles.pillRow}>
          <View style={[styles.pill, styles.pillGold]}>
            <Text style={[styles.pillText, styles.pillGoldText]}>{p.slide.legend}</Text>
          </View>
        </Rise>
      ) : null}
    </Frame>
  );
}

function Thanks(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "thanks" }> }) {
  return (
    <Frame props={p}>
      <View style={styles.artArea}>
        <Art name="believer" size={300} />
      </View>
      <Rise delay={300}>
        <Display size={56} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={650}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
    </Frame>
  );
}

function Outro(p: SlideProps & { slide: Extract<WrappedSlide, { kind: "outro" }> }) {
  const { width } = useWindowDimensions();
  return (
    <Frame props={p}>
      <View style={styles.artArea}>
        <Art name="hero-car" size={Math.min(width - 40, 340)} />
      </View>
      <Rise delay={250}>
        <Display size={52} display={p.displayFont}>
          {p.slide.title}
        </Display>
      </Rise>
      <Rise delay={500}>
        <Body style={styles.lead}>{p.slide.body}</Body>
      </Rise>
      <Rise delay={800} style={styles.buttons}>
        <Pressable
          onPress={p.onShare}
          disabled={p.sharing}
          accessibilityRole="button"
          accessibilityLabel="Share my Wrapped"
          style={({ pressed }) => [styles.primary, (pressed || p.sharing) && styles.pressed]}
        >
          <Ionicons name={Platform.OS === "ios" ? "share-outline" : "share-social-outline"} size={22} color="#16063D" />
          <Text style={styles.primaryText}>{p.sharing ? "Getting your card…" : "Share my Wrapped"}</Text>
        </Pressable>
        <Pressable
          onPress={p.onReplay}
          accessibilityRole="button"
          accessibilityLabel="Watch again"
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
        >
          <Ionicons name="refresh" size={20} color={WHITE} />
          <Text style={styles.secondaryText}>Watch again</Text>
        </Pressable>
        {p.onOpenImage ? (
          <Pressable onPress={p.onOpenImage} accessibilityRole="button" style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
            <Text style={styles.linkText}>Open image</Text>
          </Pressable>
        ) : null}
      </Rise>
    </Frame>
  );
}

export function Slide(props: SlideProps) {
  const { slide } = props;
  switch (slide.kind) {
    case "intro":
      return <Intro {...props} slide={slide} />;
    case "riderNumber":
      return <RiderNumber {...props} slide={slide} />;
    case "money":
      return <Money {...props} slide={slide} />;
    case "tried":
      return <Tried {...props} slide={slide} />;
    case "places":
      return <Places {...props} slide={slide} />;
    case "route":
      return <Route {...props} slide={slide} />;
    case "time":
      return <Time {...props} slide={slide} />;
    case "riderType":
      return <RiderType {...props} slide={slide} />;
    case "walking":
      return <Walking {...props} slide={slide} />;
    case "top100":
      return <Top100 {...props} slide={slide} />;
    case "thanks":
      return <Thanks {...props} slide={slide} />;
    case "outro":
      return <Outro {...props} slide={slide} />;
  }
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: "hidden" },
  content: { flex: 1, paddingHorizontal: 24, justifyContent: "flex-end" },
  center: { justifyContent: "center", alignItems: "center" },
  centerText: { textAlign: "center" },
  artArea: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 160 },
  kicker: { fontFamily: fonts.extrabold, fontSize: 14, letterSpacing: 2.4, textTransform: "uppercase", color: "rgba(255,255,255,0.85)" },
  body: { fontFamily: fonts.semibold, fontSize: 20, lineHeight: 27, color: "rgba(255,255,255,0.92)" },
  lead: { marginTop: 14 },
  tabular: { fontVariant: ["tabular-nums"] },
  statRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  statUnit: { fontFamily: fonts.extrabold, fontSize: 28, color: WHITE, marginBottom: 12 },
  podiumArt: { alignItems: "center", marginTop: 8 },
  steps: { flex: 1, flexDirection: "row", alignItems: "flex-end", gap: 10, marginTop: 18 },
  stepsSingle: { paddingHorizontal: "22%" },
  stepColumn: { flex: 1, justifyContent: "flex-end" },
  stepName: { fontFamily: fonts.extrabold, fontSize: 17, lineHeight: 21, color: WHITE, textAlign: "center", marginBottom: 10 },
  step: {
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    backgroundColor: "rgba(255,255,255,0.22)",
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.35)",
    alignItems: "center",
    paddingTop: 12,
  },
  stepFirst: { backgroundColor: "rgba(255,255,255,0.34)" },
  stepCount: { fontFamily: fonts.bold, fontSize: 15, color: "rgba(255,255,255,0.9)", marginTop: 2 },
  routeArt: { alignItems: "center", flex: 1, justifyContent: "center" },
  routeLabel: { fontFamily: fonts.extrabold, fontSize: 13, letterSpacing: 2, textTransform: "uppercase", color: "rgba(255,255,255,0.75)", marginBottom: 2 },
  routeTo: { marginTop: 14 },
  pillRow: { flexDirection: "row", marginTop: 18 },
  pill: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: "rgba(255,255,255,0.2)", borderWidth: 1.5, borderColor: "rgba(255,255,255,0.5)" },
  pillText: { fontFamily: fonts.extrabold, fontSize: 16, color: WHITE },
  pillGold: { backgroundColor: "#FFD54A", borderColor: "#FFF1B8" },
  pillGoldText: { color: "#3B2600" },
  buttons: { marginTop: 26, gap: 12 },
  primary: { height: 58, borderRadius: 999, backgroundColor: WHITE, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  primaryText: { fontFamily: fonts.extrabold, fontSize: 18, color: "#16063D" },
  secondary: {
    height: 54,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: "rgba(255,255,255,0.6)",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  secondaryText: { fontFamily: fonts.extrabold, fontSize: 17, color: WHITE },
  link: { alignItems: "center", paddingVertical: 6 },
  linkText: { fontFamily: fonts.bold, fontSize: 16, color: "rgba(255,255,255,0.9)", textDecorationLine: "underline" },
  pressed: { opacity: 0.75 },
});
