import { InstrumentSerif_400Regular } from '@expo-google-fonts/instrument-serif/400Regular';
import { InstrumentSerif_400Regular_Italic } from '@expo-google-fonts/instrument-serif/400Regular_Italic';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import Feather from '@expo/vector-icons/Feather';
import { useFonts } from 'expo-font';
import { DarkTheme, Stack, ThemeProvider, type ErrorBoundaryProps } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ChainProvider } from '../state/chain';
import { HandoffProvider } from '../state/handoff';
import { SessionProvider } from '../state/session';
import { color } from '../theme/tokens';

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
if (Platform.OS !== 'web') void SystemUI.setBackgroundColorAsync(color.bg).catch(() => undefined);

const theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: color.bg, card: color.bg, border: color.hairline, primary: color.text, text: color.text },
};

export default function RootLayout() {
  const [loaded, error] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    InstrumentSerif_400Regular,
    InstrumentSerif_400Regular_Italic,
    ...Feather.font,
  });

  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync().catch(() => undefined);
  }, [loaded, error]);

  if (!loaded && !error) return null;

  return (
    <ThemeProvider value={theme}>
      {/* On a laptop browser the web build keeps a phone-width column instead of stretching. */}
      <View style={styles.page}>
        <View style={Platform.OS === 'web' ? styles.webColumn : styles.fill}>
          <ChainProvider>
            <SessionProvider>
              <HandoffProvider>
                <StatusBar style="light" />
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="link" options={{ presentation: 'modal' }} />
                  <Stack.Screen name="wallet" options={{ presentation: 'modal' }} />
                  <Stack.Screen name="checkin" options={{ presentation: 'fullScreenModal' }} />
                </Stack>
              </HandoffProvider>
            </SessionProvider>
          </ChainProvider>
        </View>
      </View>
    </ThemeProvider>
  );
}

/**
 * Last-resort screen when a render throws. Uses system fonts (custom ones may be what failed) and
 * shows the technical message only in development builds.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View style={[styles.page, styles.crash]}>
      <Text style={styles.crashTitle}>Something went wrong</Text>
      <Text style={styles.crashBody}>Zylo hit an unexpected problem. Nothing was sent from your wallet.</Text>
      {__DEV__ && <Text style={styles.crashDetail}>{error.message}</Text>}
      <Pressable accessibilityRole="button" onPress={() => void retry()} style={({ pressed }) => [styles.crashButton, pressed && { opacity: 0.8 }]}>
        <Text style={styles.crashButtonText}>Try again</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  crash: { alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  crashTitle: { color: color.text, fontSize: 24, fontWeight: '600', textAlign: 'center', alignSelf: 'stretch' },
  crashBody: { color: color.textMuted, fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 320 },
  crashDetail: { color: color.textFaint, fontSize: 12, textAlign: 'center', maxWidth: 360 },
  crashButton: { marginTop: 8, height: 48, paddingHorizontal: 24, borderRadius: 999, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center' },
  crashButtonText: { color: color.onPrimary, fontSize: 15, fontWeight: '600' },
  page: { flex: 1, backgroundColor: color.bg },
  fill: { flex: 1 },
  webColumn: {
    flex: 1,
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
});
