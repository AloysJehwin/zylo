/**
 * Small key-value storage. On iOS/Android everything goes to expo-secure-store (Keychain /
 * Keystore). The web build has no secure store and falls back to localStorage, which is fine for
 * testing but weaker: anyone with access to the browser profile can read it.
 */
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const isWeb = Platform.OS === 'web';
const safeKey = (k: string) => k.replace(/[^A-Za-z0-9._-]/g, '_');

export const secureStorageKind = isWeb ? 'browser storage (web build: not hardware-backed)' : Platform.OS === 'ios' ? 'iOS Keychain' : 'Android Keystore';

export async function getItem(key: string): Promise<string | null> {
  if (isWeb) {
    try {
      return globalThis.localStorage?.getItem(`zylo:${key}`) ?? null;
    } catch {
      return null;
    }
  }
  return SecureStore.getItemAsync(safeKey(key));
}

export async function setItem(key: string, value: string): Promise<void> {
  if (isWeb) {
    globalThis.localStorage?.setItem(`zylo:${key}`, value);
    return;
  }
  await SecureStore.setItemAsync(safeKey(key), value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}

export async function deleteItem(key: string): Promise<void> {
  if (isWeb) {
    globalThis.localStorage?.removeItem(`zylo:${key}`);
    return;
  }
  await SecureStore.deleteItemAsync(safeKey(key));
}

export async function getJson<T>(key: string): Promise<T | null> {
  const raw = await getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function setJson(key: string, value: unknown): Promise<void> {
  return setItem(key, JSON.stringify(value));
}
