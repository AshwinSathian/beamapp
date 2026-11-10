import js from '@eslint/js';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import svelteConfig from './svelte.config.js';

// Rules here encode spec rules (docs/spec/frontend.md 5, security.md 4). Do not relax them; raise it instead.
export default ts.config(
  { ignores: ['node_modules', 'dist', '../server/internal/web/dist', 'playwright-report', 'test-results'] },
  js.configs.recommended,
  ...ts.configs.strictTypeChecked,
  ...svelte.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        extraFileExtensions: ['.svelte'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: ts.parser, svelteConfig } },
  },
  {
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'TSEnumDeclaration', message: 'No enums: use an `as const` object and a derived union.' },
        {
          selector: "SvelteAttribute[key.name='style']",
          message: 'CSP blocks style attributes. Use a class or a style: directive (security.md 4).',
        },
      ],
      'no-undef': 'off', // TypeScript and svelte-check resolve globals (typescript-eslint guidance)
      'no-bitwise': 'error',
      'no-console': ['error', { allow: ['error'] }],
      'no-eval': 'error',
      'no-new-func': 'error',
      'svelte/no-at-html-tags': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      // Stub and interface signatures name parameters the body does not use yet; locals must still be used.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { args: 'none', varsIgnorePattern: '^_', caughtErrors: 'none' },
      ],
    },
  },
  {
    // The engine is pure: no DOM, no WebRTC, no UI imports (engine.md).
    files: ['src/engine/**/*.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'localStorage',
        'sessionStorage',
        'RTCPeerConnection',
        'RTCDataChannel',
        'navigator',
      ],
      'no-restricted-imports': [
        'error',
        { patterns: ['../ui/*', '../net/*', '../sinks/*', '../flows/*', 'svelte', 'svelte/*'] },
      ],
    },
  },
  {
    // Byte packing and header flags are the only places bitwise operators are allowed; offsets use
    // DataView/BigInt (protocol.md 4).
    files: ['src/engine/bytes.ts', 'src/engine/frames.ts'],
    rules: { 'no-bitwise': 'off' },
  },
  {
    // Tests read JSON vectors and drive harnesses; type-safety rules that fight untyped fixtures are off here.
    files: ['**/*.test.ts', 'tests/**', 'e2e/**', 'src/engine/testing/**'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      '@typescript-eslint/no-unnecessary-type-parameters': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/require-await': 'off',
      'no-bitwise': 'off',
      'no-empty-pattern': 'off',
      'no-console': 'off',
    },
  },
  {
    files: ['*.config.ts', '*.config.js', 'eslint.config.js'],
    ...ts.configs.disableTypeChecked,
  },
);
