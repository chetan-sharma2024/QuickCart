import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const config = [
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: [
      'src/components/**/*.{ts,tsx}',
      'src/store/**/*.{ts,tsx}',
      'src/lib/client/**/*.{ts,tsx}',
      'src/app/**/{page,layout,loading,error,not-found}.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@quickcart/persistence',
              message:
                'Persistence layer cannot be imported into UI components or page shells. Delegate via src/lib/server/*.',
            },
            {
              name: '@quickcart/domain',
              message:
                'Server domain services cannot be imported directly into UI components or page shells.',
            },
            {
              name: '@quickcart/integrations',
              message:
                'External provider adapters cannot be imported into browser-facing components.',
            },
            {
              name: 'mongoose',
              message: 'Mongoose must never be imported into client or UI modules.',
            },
          ],
          patterns: ['node:*'],
        },
      ],
    },
  },
  {
    ignores: ['.next/**', 'out/**', 'build/**', 'next-env.d.ts'],
  },
];

export default config;
