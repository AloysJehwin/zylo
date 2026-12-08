// Metro config. Expo (SDK 52+) configures the pnpm monorepo itself (watchFolders, node_modules
// lookup), so this only pins a few packages to a single copy: the SDK in packages/sdk resolves
// `viem` from the repo root, which pnpm installs as a separate copy (different TypeScript peer).
// Two viem copies would double the bundle and break `instanceof BaseError` in the SDK's error
// decoding, so every `viem` import resolves as if it came from this app.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const SINGLETONS = ['viem', 'react', 'react-native'];
const fromApp = path.join(__dirname, 'package.json');

const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const pinned = SINGLETONS.some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
  const ctx = pinned ? { ...context, originModulePath: fromApp } : context;
  return upstream ? upstream(ctx, moduleName, platform) : context.resolveRequest(ctx, moduleName, platform);
};

module.exports = config;
