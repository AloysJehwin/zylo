import * as Clipboard from 'expo-clipboard';
import { Platform, Share } from 'react-native';
import { haptic } from './haptics';

export async function copyText(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    haptic.select();
    return true;
  } catch {
    return false;
  }
}

/** Opens the share sheet; on web without navigator.share, copies instead. Returns what happened. */
export async function shareText(message: string, title?: string): Promise<'shared' | 'copied' | 'dismissed' | 'failed'> {
  if (Platform.OS === 'web') {
    const nav = globalThis.navigator as Navigator | undefined;
    if (nav?.share) {
      try {
        await nav.share({ text: message, ...(title ? { title } : {}) });
        return 'shared';
      } catch {
        return 'dismissed';
      }
    }
    return (await copyText(message)) ? 'copied' : 'failed';
  }
  try {
    const r = await Share.share({ message, ...(title ? { title } : {}) });
    return r.action === Share.dismissedAction ? 'dismissed' : 'shared';
  } catch {
    return (await copyText(message)) ? 'copied' : 'failed';
  }
}
