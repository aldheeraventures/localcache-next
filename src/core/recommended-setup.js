/** Build the recommended all-services preset without altering unrelated preferences. */
export function applyRecommendedPreferences(state) {
  return {
    ...state,
    globalEnabled: true,
    preferences: {
      ...state.preferences,
      protectionScope: 'all-sites',
      adAndTrackerProtection: true,
      cryptominerProtection: true
    }
  };
}

/** Preserve the existing site evidence and feedback while enabling both learning controls. */
export function applyRecommendedLearning(state) {
  return { ...state, enabled: true, autoEnroll: true };
}
