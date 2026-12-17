import { useMemo } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { wrappedSlides } from "@rida/shared";
import { fonts } from "@rida/mobile-shared";
import { StoryPlayer } from "../components/wrapped/StoryPlayer";
import { useMyWrapped } from "../lib/wrapped";

/**
 * CampusRide Wrapped, full screen (opened from Home or Account). Its own
 * look, not the app's: bold gradients, big type, 3D art.
 */
export default function WrappedRoute() {
  const router = useRouter();
  const params = useLocalSearchParams<{ start?: string; still?: string }>();
  const { wrapped, isLoading } = useMyWrapped();
  const slides = useMemo(() => (wrapped?.story ? wrappedSlides(wrapped.story, wrapped.title) : []), [wrapped]);
  const close = () => (router.canGoBack() ? router.back() : router.replace("/"));

  return (
    <View style={styles.root}>
      <Stack.Screen options={{ presentation: "fullScreenModal", animation: "fade", gestureEnabled: false }} />
      <StatusBar style="light" />
      {wrapped?.story ? (
        <StoryPlayer
          slides={slides}
          timeType={wrapped.story.timeType}
          share={wrapped.share}
          firstName={wrapped.story.firstName}
          onClose={close}
          start={Number(params.start ?? 0) || 0}
          still={params.still === "1"}
        />
      ) : (
        <View style={styles.center}>
          {isLoading ? (
            <ActivityIndicator color="#FFFFFF" accessibilityLabel="Loading your Wrapped" />
          ) : (
            <Text style={styles.message} onPress={close} accessibilityRole="button">
              CampusRide Wrapped isn&apos;t available right now. Tap to go back.
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0E0A24" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  message: { fontFamily: fonts.semibold, fontSize: 18, lineHeight: 25, color: "#FFFFFF", textAlign: "center" },
});
