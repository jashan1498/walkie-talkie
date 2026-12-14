import { useEffect, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from '@/lib/theme';

export type PttVisualState = 'idle' | 'requesting' | 'talking' | 'listening' | 'offline';

const LOOK: Record<PttVisualState, { fill: string; ring: string; label: string }> = {
  idle: { fill: colors.surfaceRaised, ring: colors.border, label: 'Hold to talk' },
  requesting: { fill: '#3A2C0B', ring: colors.waiting, label: 'Connecting…' },
  talking: { fill: '#0E3B22', ring: colors.talk, label: 'Talking' },
  listening: { fill: '#0F2547', ring: colors.listen, label: 'Listening' },
  offline: { fill: colors.surface, ring: colors.border, label: 'Offline' },
};

interface Props {
  state: PttVisualState;
  sublabel?: string;
  onPressIn(): void;
  onPressOut(): void;
}

/** The big push-to-talk button. Press and hold; release to send. */
export function PttButton({ state, sublabel, onPressIn, onPressOut }: Props) {
  const [pulse] = useState(() => new Animated.Value(0));
  const active = state === 'talking' || state === 'listening';

  useEffect(() => {
    if (!active) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, {
        toValue: 1,
        duration: 1200,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [active, pulse]);

  const look = LOOK[state];
  return (
    <View style={styles.wrap}>
      {active && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.halo,
            {
              borderColor: look.ring,
              opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.35] }) }],
            },
          ]}
        />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Push to talk"
        accessibilityHint="Hold to speak to the channel, release to send"
        testID="ptt-button"
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        disabled={state === 'offline'}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: look.fill, borderColor: look.ring, transform: [{ scale: pressed ? 0.96 : 1 }] },
        ]}
      >
        <Text style={styles.label}>{look.label}</Text>
        {sublabel ? (
          <Text style={styles.sublabel} numberOfLines={1}>
            {sublabel}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

const SIZE = 168;

const styles = StyleSheet.create({
  wrap: { width: SIZE * 1.4, height: SIZE * 1.4, alignItems: 'center', justifyContent: 'center' },
  halo: { position: 'absolute', width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderWidth: 6 },
  button: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    borderWidth: 4,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  label: { color: colors.text, fontSize: 20, fontWeight: '700' },
  sublabel: { color: colors.muted, fontSize: 13, marginTop: 6, maxWidth: SIZE - 24, textAlign: 'center' },
});
