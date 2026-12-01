module.exports = {
  root: true,
  extends: '@react-native',
  ignorePatterns: ['android/', 'node_modules/', 'coverage/'],
  rules: {
    // `void somePromise()` is Awaaz's explicit marker for a deliberately unawaited
    // promise (fire-and-forget UI handlers). Allowed as a statement, banned as an
    // expression, which is the dangerous form.
    'no-void': ['error', { allowAsStatement: true }],
  },
  overrides: [
    {
      // `awaaz_server/` is plain Node ESM, not React Native: it runs on the machine that
      // holds the Azure key, so `Buffer` and `process` are real and `react-native` is not.
      files: ['awaaz_server/**/*.js'],
      env: { node: true, es2022: true, 'react-native/react-native': false },
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
  ],
};
