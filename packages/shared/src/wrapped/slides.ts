/**
 * Wrapped's words: every slide's lines and the share card's, built from a
 * WrappedStory (wrapped.ts). The rider app draws the slides; the server draws
 * the card. Art names are file names in packages/mobile-shared/assets/wrapped/.
 */
import { formatCedis } from "../format/currency";
import {
  TOP_RIDERS,
  storySegment,
  type WrappedRideStyle,
  type WrappedRiderType,
  type WrappedStory,
  type WrappedTimeType,
} from "./wrapped";

export const WRAPPED_ART = [
  "hero-car", "pioneer-medal", "money-stack", "podium", "route-map",
  "early-bird", "midday-rusher", "afternoon-hustler", "late-bloomer",
  "scholar", "social-butterfly", "foodie", "explorer", "homebody", "commuter",
  "trophy", "sneakers", "believer", "hourglass",
] as const;
export type WrappedArt = (typeof WRAPPED_ART)[number];

/** A bold two-stop gradient and the text colour that reads on it. */
export interface WrappedPalette {
  from: string;
  to: string;
  ink: string;
}

const WHITE = "#FFFFFF";

export const RIDER_TYPE_PALETTES: Record<WrappedRiderType, WrappedPalette> = {
  SCHOLAR: { from: "#2A1BD8", to: "#00B4F0", ink: WHITE },
  FOODIE: { from: "#E8380D", to: "#FFB31A", ink: WHITE },
  SOCIAL_BUTTERFLY: { from: "#E5157A", to: "#8B4DFF", ink: WHITE },
  HOMEBODY: { from: "#007A55", to: "#7ED957", ink: WHITE },
  COMMUTER: { from: "#0038D1", to: "#12C9A0", ink: WHITE },
  EXPLORER: { from: "#5B12D6", to: "#FF4766", ink: WHITE },
  FOUNDING_RIDER: { from: "#1A1446", to: "#C98A00", ink: WHITE },
};

export const TIME_TYPE_INFO: Record<WrappedTimeType, { art: WrappedArt; name: string; line: string }> = {
  EARLY_BIRD: { art: "early-bird", name: "Early Bird", line: "Most of your rides started before 10am. You don't wait for the day, you start it." },
  MIDDAY_RUSHER: { art: "midday-rusher", name: "Midday Rusher", line: "10am to 2pm was your time. Right in the middle of campus life." },
  AFTERNOON_HUSTLER: { art: "afternoon-hustler", name: "Afternoon Hustler", line: "You owned the 2pm–5pm stretch." },
  LATE_BLOOMER: { art: "late-bloomer", name: "Late Bloomer", line: "You came alive after 5pm." },
};

export const RIDER_TYPE_INFO: Record<WrappedRiderType, { art: WrappedArt; name: string; line: (story: WrappedStory) => string }> = {
  SCHOLAR: { art: "scholar", name: "The Scholar", line: () => "Lectures, faculties, libraries. Academic weapon." },
  FOODIE: { art: "foodie", name: "The Foodie", line: () => "You knew exactly where the good food was." },
  SOCIAL_BUTTERFLY: {
    art: "social-butterfly",
    name: "The Social Butterfly",
    line: () => "Other people's halls saw you more than they saw some of their residents.",
  },
  HOMEBODY: { art: "homebody", name: "The Homebody", line: () => "Wherever you went, you always found your way home." },
  COMMUTER: { art: "commuter", name: "The Commuter", line: () => "Diaspora to main campus and back. You covered real distance." },
  EXPLORER: { art: "explorer", name: "The Explorer", line: (s) => `${s.distinctPlaces} different places. You saw all of campus.` },
  FOUNDING_RIDER: { art: "pioneer-medal", name: "The Founding Rider", line: () => "You were here at the very start." },
};

export const RIDE_STYLE_LABELS: Record<WrappedRideStyle, string> = {
  SQUAD_RIDER: "Squad Rider",
  SOLO_VIP: "Solo VIP",
  THE_PLANNER: "The Planner",
};

/** "3 times", "once", "twice". */
export function timesWord(n: number): string {
  return n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;
}

/** "1 ride", "4 rides". */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** "Saturday 22 November" (Ghana time = UTC). */
export function wrappedDate(iso: string): string {
  const d = new Date(iso);
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${days[d.getUTCDay()]} ${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

/** "950+" (whole fifties below 1,000, hundreds above), or the exact number under 50. */
export function ridersLabel(total: number): string {
  if (total < 50) return String(total);
  const step = total < 1000 ? 50 : 100;
  return `${(Math.floor(total / step) * step).toLocaleString("en-US")}+`;
}

export type WrappedSlide =
  | { kind: "intro"; art: "hero-car"; title: string; body: string }
  | { kind: "riderNumber"; art: "pioneer-medal"; title: string; body: string; number: number }
  | { kind: "money"; art: "money-stack"; rides: number; spentPesewas: number; title: string; body: string }
  | { kind: "tried"; art: "hourglass"; title: string; body: string }
  | { kind: "places"; art: "podium"; title: string; places: { name: string; count: number }[] }
  | { kind: "route"; art: "route-map"; title: string; from: string; to: string; times: string; body: string }
  | { kind: "time"; art: WrappedArt; title: string; body: string }
  | { kind: "riderType"; art: WrappedArt; buildUp: string; title: string; body: string; pill: string | null; palette: WrappedPalette }
  | { kind: "walking"; art: "sneakers"; title: string; body: string }
  | { kind: "top100"; art: "trophy"; rank: number; title: string; body: string; legend: string | null }
  | { kind: "thanks"; art: "believer"; title: string; body: string }
  | { kind: "outro"; art: "hero-car"; title: string; body: string };

export type WrappedSlideKind = WrappedSlide["kind"];

/** Every slide this rider sees, in order (slides with nothing to say are left out). */
export function wrappedSlides(story: WrappedStory, title: string): WrappedSlide[] {
  const segment = storySegment(story);
  const slides: WrappedSlide[] = [
    {
      kind: "intro",
      art: "hero-car",
      title: `${title}.`,
      body: `${plural(story.weeks, "week")}. Here's your ride story.`,
    },
    {
      kind: "riderNumber",
      art: "pioneer-medal",
      number: story.riderNumber,
      title: `Rider #${story.riderNumber.toLocaleString("en-US")}`,
      body: `You joined on ${wrappedDate(story.joinedAt)}. One of our founding riders.`,
    },
  ];

  if (segment === "REGULAR") {
    slides.push({
      kind: "money",
      art: "money-stack",
      rides: story.completed,
      spentPesewas: story.spentPesewas,
      title: `${plural(story.completed, "ride")} · ${formatCedis(story.spentPesewas)}`,
      body: "That's your semester on CampusRide.",
    });
  } else if (segment === "BELIEVER") {
    slides.push({
      kind: "tried",
      art: "hourglass",
      title: `You tried ${timesWord(story.requests)}.`,
      body: "Our cars couldn't keep up with you yet. That's on us, not you.",
    });
  } else {
    slides.push({
      kind: "tried",
      art: "hourglass",
      title: `${plural(story.requests, "request")}. ${plural(story.completed, "ride")}.`,
      body: `You still came back on ${plural(story.activeDays, "different day")}. Respect.`,
    });
  }

  if (story.topPlaces.length > 0) {
    slides.push({
      kind: "places",
      art: "podium",
      title: story.topPlaces.length === 1 ? "Your top destination" : `Your top ${story.topPlaces.length} destinations`,
      places: story.topPlaces,
    });
  }
  if (story.topRoute) {
    slides.push({
      kind: "route",
      art: "route-map",
      title: "Your route",
      from: story.topRoute.from,
      to: story.topRoute.to,
      times: timesWord(story.topRoute.count),
      body: `${story.topRoute.from} → ${story.topRoute.to}, ${timesWord(story.topRoute.count)}.`,
    });
  }

  const time = TIME_TYPE_INFO[story.timeType];
  slides.push({ kind: "time", art: time.art, title: `${time.name}.`, body: time.line });

  const type = RIDER_TYPE_INFO[story.riderType];
  slides.push({
    kind: "riderType",
    art: type.art,
    buildUp: "And your rider type is...",
    title: `${type.name}.`,
    body: type.line(story),
    pill: story.rideStyle ? RIDE_STYLE_LABELS[story.rideStyle] : null,
    palette: RIDER_TYPE_PALETTES[story.riderType],
  });

  if (segment === "REGULAR" && story.walkingKm >= 0.5) {
    slides.push({
      kind: "walking",
      art: "sneakers",
      title: `You skipped ~${story.walkingKm} km of walking.`,
      body: `That's about ${plural(story.walkingMinutes, "minute")} your legs got back.`,
    });
  }
  if (story.rank !== null && story.rank <= TOP_RIDERS) {
    slides.push({
      kind: "top100",
      art: "trophy",
      rank: story.rank,
      title: `You're #${story.rank} out of ${ridersLabel(story.totalRiders)} riders.`,
      body: "One of CampusRide's top 100.",
      legend: story.rank <= 10 ? "Top 10. Legend." : null,
    });
  }

  slides.push(
    segment === "REGULAR"
      ? {
          kind: "thanks",
          art: "believer",
          title: "Thank you.",
          body: "You rode with us from day one. Every trip you took helped build CampusRide.",
        }
      : {
          kind: "thanks",
          art: "believer",
          title: "Thank you for believing.",
          body: "You kept trying while we were still finding enough drivers. Semester 2 is for you.",
        },
    {
      kind: "outro",
      art: "hero-car",
      title: "Semester 2 is coming.",
      body: "More drivers. Better rides. Thank you for riding with CampusRide.",
    },
  );
  return slides;
}

// ─── The share card ─────────────────────────────────────────────────────────

export interface WrappedCard {
  header: string;
  art: WrappedArt;
  riderType: string;
  timeType: string;
  palette: WrappedPalette;
  /** 2–3 tiles: a big value and a small label. */
  tiles: { value: string; label: string }[];
  /** "Ama's ride story". */
  byline: string;
  footer: string;
}

/** First name only (the share card is public). */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/**
 * The share card's content. NEVER: home place, pickups, phone, money, or
 * anyone else. Only the rider's type, time type, ride count, top
 * destination and top-100 place.
 */
export function wrappedCard(story: WrappedStory, title: string): WrappedCard {
  const type = RIDER_TYPE_INFO[story.riderType];
  const tiles: WrappedCard["tiles"] = [
    story.segment === "BELIEVER"
      ? { value: String(story.requests), label: story.requests === 1 ? "request" : "requests" }
      : { value: String(story.completed), label: story.completed === 1 ? "ride" : "rides" },
  ];
  if (story.topPlaces[0]) tiles.push({ value: story.topPlaces[0].name, label: "top destination" });
  if (story.rank !== null && story.rank <= TOP_RIDERS) tiles.push({ value: `#${story.rank}`, label: "top 100 rider" });
  const first = firstNameOf(story.firstName);
  return {
    header: `CampusRide Wrapped · ${title}`,
    art: type.art,
    riderType: type.name,
    timeType: TIME_TYPE_INFO[story.timeType].name,
    palette: RIDER_TYPE_PALETTES[story.riderType],
    tiles,
    byline: first ? `${first}'s ride story` : "My ride story",
    footer: "campusride.app",
  };
}
