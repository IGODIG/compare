// Catches names used without being declared (a whole class of crashes that only show when a button is pressed).
// Run: npx eslint .   (CI runs it on every push)
import globals from 'globals';

export default [
  { ignores: ['assets/phones/**', 'index-complet.html', 'node_modules/**'] },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: {
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-redeclare': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'prefer-const': ['error', { destructuring: 'all' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  { files: ['worker/**'], languageOptions: { globals: { ...globals.serviceworker } } },
  { files: ['tests/**', 'scripts/**'], languageOptions: { globals: { ...globals.node } } },
];
