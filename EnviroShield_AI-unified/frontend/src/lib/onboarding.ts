export const ONBOARDING_STORAGE_KEY = "enviroshield_onboarding_completed_v1";
export const ONBOARDING_STEP_COUNT = 5;

export function readOnboardingCompleted(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
  } catch {
    // First-run state is best-effort in private/embedded contexts.
  }
}
