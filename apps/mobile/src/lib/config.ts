import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Where the server lives.
 * - Builds for TestFlight / the APK set EXPO_PUBLIC_API_URL (see eas.json).
 * - In development the app talks to port 4000 on the machine running Metro,
 *   so a phone on the same Wi-Fi works without any setup.
 */
function resolveApiUrl(): string {
  if (process.env.EXPO_PUBLIC_API_URL) return process.env.EXPO_PUBLIC_API_URL;

  const devHost = Constants.expoConfig?.hostUri?.split(':')[0];
  if (devHost) return `http://${devHost}:4000`;
  return Platform.OS === 'android' ? 'http://10.0.2.2:4000' : 'http://localhost:4000';
}

export const API_URL = resolveApiUrl().replace(/\/$/, '');
export const WS_URL = API_URL.replace(/^http/, 'ws');
