import * as SecureStore from 'expo-secure-store';

/** Small persistent key-value store. Keychain / Keystore on devices. */
export const kv = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  remove: (key: string) => SecureStore.deleteItemAsync(key),
};
