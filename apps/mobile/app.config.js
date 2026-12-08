// Expo app config. Deployment files are read here, at build/start time, from
// contracts/deployments/<chainId>.json (override the folder with ZYLO_DEPLOYMENTS_DIR) and
// passed to the app through `extra`. Restart `expo start` after a redeploy.
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const CHAIN_IDS = [31337, 97, 56];

function deploymentsDir() {
  const dir = process.env.ZYLO_DEPLOYMENTS_DIR;
  if (!dir) return path.join(REPO_ROOT, 'contracts', 'deployments');
  return path.isAbsolute(dir) ? dir : path.resolve(REPO_ROOT, dir);
}

function readDeployments() {
  const dir = deploymentsDir();
  const out = {};
  for (const id of CHAIN_IDS) {
    const file = path.join(dir, `${id}.json`);
    if (!fs.existsSync(file)) continue;
    try {
      out[String(id)] = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      console.warn(`[zylo] could not read ${file}: ${e.message}`);
    }
  }
  return out;
}

const OFFICIAL_AGENT_ID_REGISTRY = '0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F';

/**
 * Loud warnings at build time, so a shared build never silently ships without contracts or
 * against a mock Agent ID registry. The app refuses those deployments at runtime too.
 */
function checkProductionBuild(deployments) {
  const net = process.env.EXPO_PUBLIC_ZYLO_NETWORK?.trim() || (process.env.NODE_ENV === 'production' ? 'bsc' : 'local');
  if (net !== 'bsc') return;
  const d = deployments['56'];
  if (!d) {
    console.warn('[zylo] No contracts/deployments/56.json: this mainnet build will show "Zylo is getting ready" until you deploy and rebuild.');
  } else if (d.mockAgentIdRegistry || String(d.agentIdRegistry).toLowerCase() !== OFFICIAL_AGENT_ID_REGISTRY.toLowerCase()) {
    console.warn('[zylo] 56.json does not use the official Agent ID registry: the app will refuse it.');
  }
}

// EAS project (Expo Go links via EAS Update, and EAS builds): @aloysjehwin/zylo, created with
// `eas init`. EAS_PROJECT_ID and EXPO_OWNER override it for a fork under another Expo account.
const EAS_PROJECT_ID = process.env.EAS_PROJECT_ID?.trim() || 'fc43b5f1-e431-4640-9bf3-4088a2c77ac8';
const EXPO_OWNER = process.env.EXPO_OWNER?.trim() || 'aloysjehwin';
// Expo Go only loads updates published for its own runtime (exposdk:<SDK>). `scripts/publish-expo-go.sh`
// sets ZYLO_EXPO_GO=1 for that; native builds keep the app-version runtime, so an installed APK
// never picks up a bundle meant for Expo Go.
const RUNTIME_VERSION = process.env.ZYLO_EXPO_GO === '1' ? { policy: 'sdkVersion' } : { policy: 'appVersion' };

module.exports = () => {
  const deployments = readDeployments();
  checkProductionBuild(deployments);
  return {
    expo: {
      name: 'Zylo',
      slug: 'zylo',
      scheme: 'zylo',
      version: '1.0.0',
      description: 'Fair event booking for Binance Agent ID holders on BNB Chain.',
      orientation: 'portrait',
      icon: './assets/icon.png',
      userInterfaceStyle: 'dark',
      backgroundColor: '#0E0F11',
      owner: EXPO_OWNER,
      runtimeVersion: RUNTIME_VERSION,
      updates: { url: `https://u.expo.dev/${EAS_PROJECT_ID}` },
      ios: {
        supportsTablet: false,
        bundleIdentifier: 'app.zylo.guest',
        buildNumber: '1',
        config: { usesNonExemptEncryption: false },
      },
      android: {
        package: 'app.zylo.guest',
        versionCode: 1,
        // Only the camera is needed (door and invite QR codes). No microphone, no storage, and no
        // "display over other apps" (the Expo template adds it for the dev menu; release builds
        // don't need it, and it looks alarming on an APK install screen).
        blockedPermissions: [
          'android.permission.RECORD_AUDIO',
          'android.permission.SYSTEM_ALERT_WINDOW',
          'android.permission.READ_EXTERNAL_STORAGE',
          'android.permission.WRITE_EXTERNAL_STORAGE',
        ],
        adaptiveIcon: {
          backgroundColor: '#0E0F11',
          foregroundImage: './assets/android-icon-foreground.png',
          backgroundImage: './assets/android-icon-background.png',
          monochromeImage: './assets/android-icon-monochrome.png',
        },
        predictiveBackGestureEnabled: false,
      },
      web: {
        output: 'single',
        bundler: 'metro',
        favicon: './assets/favicon.png',
        name: 'Zylo',
        shortName: 'Zylo',
        description: 'Fair event booking for Binance Agent ID holders on BNB Chain.',
        themeColor: '#0E0F11',
        backgroundColor: '#0E0F11',
      },
      plugins: [
        'expo-router',
        ['expo-secure-store', { configureAndroidBackup: true }],
        'expo-font',
        [
          'expo-splash-screen',
          { backgroundColor: '#0E0F11', image: './assets/splash-icon.png', imageWidth: 120 },
        ],
        [
          'expo-camera',
          {
            cameraPermission:
              'Zylo uses the camera to scan the door check-in code and wallet address QR codes.',
            microphonePermission: false,
            recordAudioAndroid: false,
          },
        ],
      ],
      experiments: {
        typedRoutes: false,
      },
      extra: {
        deployments,
        deploymentsDir: path.relative(REPO_ROOT, deploymentsDir()) || '.',
        eas: { projectId: EAS_PROJECT_ID },
      },
    },
  };
};
