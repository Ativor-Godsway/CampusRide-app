import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Image } from "expo-image";
import { Ionicons } from "@expo/vector-icons";
import { fonts, haptics, radii } from "@rida/mobile-shared";
import { wrappedArt } from "./art";

/** Home's way in to Wrapped: a bold little card above "Where to?". */
export function WrappedEntryCard({ title, onPress }: { title: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={() => {
        haptics.impactLight();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={`Your CampusRide Wrapped is here. ${title}. Open your ride story.`}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Svg width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="wrapped-entry" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#2B0A7A" />
              <Stop offset="1" stopColor="#E0177A" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#wrapped-entry)" />
        </Svg>
      </View>
      <View style={styles.text}>
        <Text style={styles.kicker} maxFontSizeMultiplier={1.2}>
          {`Wrapped · ${title}`}
        </Text>
        <Text style={styles.title} maxFontSizeMultiplier={1.2}>
          Your ride story is here
        </Text>
        <View style={styles.cta}>
          <Text style={styles.ctaText} maxFontSizeMultiplier={1.2}>
            Watch it
          </Text>
          <Ionicons name="play" size={14} color="#2B0A7A" />
        </View>
      </View>
      <Image source={wrappedArt["hero-car"]} style={styles.art} contentFit="contain" accessible={false} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 14, borderRadius: radii.lg, overflow: "hidden", flexDirection: "row", alignItems: "center", minHeight: 112 },
  pressed: { opacity: 0.85 },
  text: { flex: 1, paddingVertical: 14, paddingLeft: 16 },
  kicker: { fontFamily: fonts.extrabold, fontSize: 11, letterSpacing: 1.6, textTransform: "uppercase", color: "rgba(255,255,255,0.85)" },
  title: { fontFamily: fonts.extrabold, fontSize: 20, lineHeight: 24, color: "#FFFFFF", marginTop: 4 },
  cta: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", marginTop: 10, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "#FFFFFF" },
  ctaText: { fontFamily: fonts.extrabold, fontSize: 14, color: "#2B0A7A" },
  art: { width: 132, height: 132, marginRight: -14 },
});
