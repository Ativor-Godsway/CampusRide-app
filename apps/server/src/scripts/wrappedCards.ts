/**
 * Draws the Wrapped share card for made-up riders, one per segment and rider
 * type, into a folder (no database): to look at the card after changing its
 * layout, art or words.
 *
 *   npm run wrapped:cards -- <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { wrappedCard, type WrappedStory } from "@rida/shared";
import { renderWrappedCard } from "../services/wrapped/card";

const base: WrappedStory = {
  firstName: "Ama",
  joinedAt: "2026-11-20T12:00:00.000Z",
  riderNumber: 312,
  weeks: 3,
  requests: 14,
  completed: 11,
  spentPesewas: 8200,
  activeDays: 9,
  topPlaces: [
    { name: "Balme Library", count: 6 },
    { name: "Night Market", count: 4 },
    { name: "Akuafo Hall", count: 3 },
  ],
  topRoute: { from: "Akuafo Hall", to: "Balme Library", count: 5 },
  timeType: "EARLY_BIRD",
  riderType: "SCHOLAR",
  distinctPlaces: 4,
  rideStyle: "SQUAD_RIDER",
  segment: "REGULAR",
  rank: null,
  totalRiders: 987,
  walkingKm: 14.2,
  walkingMinutes: 170,
};

export const SAMPLE_STORIES: Record<string, WrappedStory> = {
  "c-regular-scholar": base,
  "top100-foodie": { ...base, riderType: "FOODIE", timeType: "LATE_BLOOMER", rank: 7, completed: 23, topPlaces: [{ name: "Night Market", count: 9 }] },
  "b-patient-commuter": {
    ...base,
    firstName: "Kwame",
    segment: "PATIENT",
    requests: 12,
    completed: 2,
    riderType: "COMMUTER",
    timeType: "AFTERNOON_HUSTLER",
    topPlaces: [{ name: "Jean Nelson Aka Hall", count: 5 }],
  },
  "a-believer-founding": {
    ...base,
    firstName: "Esi",
    segment: "BELIEVER",
    requests: 2,
    completed: 0,
    riderType: "FOUNDING_RIDER",
    timeType: "MIDDAY_RUSHER",
    rideStyle: null,
    walkingKm: 0,
    walkingMinutes: 0,
    topPlaces: [{ name: "University of Ghana Business School", count: 2 }],
  },
  "c-social-butterfly": { ...base, riderType: "SOCIAL_BUTTERFLY", topPlaces: [{ name: "Volta Hall", count: 5 }] },
  "c-homebody": { ...base, riderType: "HOMEBODY", topPlaces: [{ name: "Legon Hall", count: 7 }] },
  "c-explorer": { ...base, riderType: "EXPLORER", distinctPlaces: 9, topPlaces: [{ name: "Sarbah Park", count: 2 }] },
};

async function main(): Promise<void> {
  const out = path.resolve(process.argv[2] ?? "wrapped-cards");
  mkdirSync(out, { recursive: true });
  for (const [name, story] of Object.entries(SAMPLE_STORIES)) {
    const started = Date.now();
    writeFileSync(path.join(out, `${name}.png`), await renderWrappedCard(wrappedCard(story, "Semester 1")));
    console.log(`${name}.png (${Date.now() - started} ms)`);
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
