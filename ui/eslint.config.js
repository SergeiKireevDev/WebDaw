// Lint for the UI: ESLint's and typescript-eslint's recommended rules, and React's rules of hooks.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'src/api/schema.d.ts'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // the established rules of hooks; the React Compiler rules that newer versions add to
      // "recommended" assume code built with the compiler, which this app is not (its canvases
      // and device panels deliberately keep imperative state in refs and mutable models)
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  { files: ['vite.config.ts', 'vitest.config.ts', 'eslint.config.js'], languageOptions: { globals: { ...globals.node } } },
  // tests fake browser APIs (WebSocket, Web Audio, MIDI, fetch) whose shapes are loose by nature
  { files: ['test/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
);
