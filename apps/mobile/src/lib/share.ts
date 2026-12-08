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

/**
 * The phone's own share sheet, for "More apps" in the app's share sheet (components/ShareSheet).
 * Nothing calls the browser's share popup: on web this copies instead.
 */
export async function systemShare(message: string, title?: string): Promise<'shared' | 'copied' | 'dismissed' | 'failed'> {
  if (Platform.OS === 'web') return (await copyText(message)) ? 'copied' : 'failed';
  try {
    const r = await Share.share({ message, ...(title ? { title } : {}) });
    return r.action === Share.dismissedAction ? 'dismissed' : 'shared';
  } catch {
    return (await copyText(message)) ? 'copied' : 'failed';
  }
}
