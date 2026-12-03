import { WelcomeScreen } from "@rida/mobile-shared";
import { SHARED_FROM_PESEWAS, formatCedis } from "@rida/shared";

/** The rider app's front door: one button, "Continue with phone number". */
export default function Welcome() {
  return (
    <WelcomeScreen
      title="Rides around Legon in minutes"
      body={`Shared trips from ${formatCedis(SHARED_FROM_PESEWAS)}. Pay your driver in cash.`}
    />
  );
}
