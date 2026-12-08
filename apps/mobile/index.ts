// Polyfills must run before viem or expo-router load (crypto.getRandomValues, TextDecoder).
import './src/polyfills';
import 'expo-router/entry';
