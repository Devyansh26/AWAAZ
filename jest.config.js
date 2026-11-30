/**
 * Jest configuration.
 *
 * Only `*.test.ts(x)` files are treated as tests, so helpers and fakes can live beside
 * them in `__tests__/` without being collected. The extra `transformIgnorePatterns`
 * entries cover the ESM-only packages Awaaz depends on.
 */
module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?' +
      '|zustand|react-native-mmkv|react-native-nitro-modules|nitro-core' +
      '|@react-navigation|react-native-screens|react-native-safe-area-context)/)',
  ],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/native/specs/**'],
};
