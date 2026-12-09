const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', '.expo/*'],
    rules: {
      // React Native's own idiom is `useRef(new Animated.Value(0)).current`; this rule reports every use of it as an error.
      'react-hooks/refs': 'off',
    },
  },
]);
