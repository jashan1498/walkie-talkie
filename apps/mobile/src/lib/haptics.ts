import * as Haptics from 'expo-haptics';

const run = (effect: () => Promise<void>) => {
  effect().catch(() => undefined);
};

/** Distinct buzzes so staff can tell what happened without looking at the screen. */
export const haptics = {
  press: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy)),
  granted: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  denied: () => run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
  incoming: () => run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
};
