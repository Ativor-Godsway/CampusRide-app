/* eslint-disable @typescript-eslint/no-require-imports -- Metro bundles images and fonts via require(); the standard React Native pattern. */
import type { ImageSourcePropType } from "react-native";
import type { WrappedArt } from "@rida/shared";

/**
 * Wrapped's artwork: 512 px webp made from the 1024 px PNGs by
 * scripts/wrapped/assets.py (which also makes the server's PNG copies).
 * To replace one: same file name, run the script. Only the rider app
 * requires these, so the driver app's bundle never carries them.
 */
export const wrappedArt: Record<WrappedArt, ImageSourcePropType> = {
  "hero-car": require("../../../../packages/mobile-shared/assets/wrapped/hero-car.webp"),
  "pioneer-medal": require("../../../../packages/mobile-shared/assets/wrapped/pioneer-medal.webp"),
  "money-stack": require("../../../../packages/mobile-shared/assets/wrapped/money-stack.webp"),
  podium: require("../../../../packages/mobile-shared/assets/wrapped/podium.webp"),
  "route-map": require("../../../../packages/mobile-shared/assets/wrapped/route-map.webp"),
  "early-bird": require("../../../../packages/mobile-shared/assets/wrapped/early-bird.webp"),
  "midday-rusher": require("../../../../packages/mobile-shared/assets/wrapped/midday-rusher.webp"),
  "afternoon-hustler": require("../../../../packages/mobile-shared/assets/wrapped/afternoon-hustler.webp"),
  "late-bloomer": require("../../../../packages/mobile-shared/assets/wrapped/late-bloomer.webp"),
  scholar: require("../../../../packages/mobile-shared/assets/wrapped/scholar.webp"),
  "social-butterfly": require("../../../../packages/mobile-shared/assets/wrapped/social-butterfly.webp"),
  foodie: require("../../../../packages/mobile-shared/assets/wrapped/foodie.webp"),
  explorer: require("../../../../packages/mobile-shared/assets/wrapped/explorer.webp"),
  homebody: require("../../../../packages/mobile-shared/assets/wrapped/homebody.webp"),
  commuter: require("../../../../packages/mobile-shared/assets/wrapped/commuter.webp"),
  trophy: require("../../../../packages/mobile-shared/assets/wrapped/trophy.webp"),
  sneakers: require("../../../../packages/mobile-shared/assets/wrapped/sneakers.webp"),
  believer: require("../../../../packages/mobile-shared/assets/wrapped/believer.webp"),
  hourglass: require("../../../../packages/mobile-shared/assets/wrapped/hourglass.webp"),
};

/** Bricolage Grotesque ExtraBold (SIL Open Font License), Wrapped's display type. Loaded at runtime, so it ships in an update. */
export const WRAPPED_FONT = "BricolageGrotesque_800ExtraBold";
export const wrappedFontFile = require("../../../../packages/mobile-shared/assets/fonts/BricolageGrotesque_800ExtraBold.ttf");
