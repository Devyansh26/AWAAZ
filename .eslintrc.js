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
};
