/**
 * The one door to the Zylo SDK's browser entry. Pages import SDK reads, prepare* builders,
 * codecs and verifiers from here, so swapping in the v0.3 SDK modules (rooms, check-in key,
 * sign-in) is a one-file change.
 */
export * from '@zylo/sdk/browser';
