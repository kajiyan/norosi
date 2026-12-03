import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const eslintConfig = [
  {
    ignores: [
      'node_modules/**',
      '.next/**',
      'out/**',
      'build/**',
      'next-env.d.ts',
      'jest.config.mjs',
      'jest.setup.js',
      'eslint.config.mjs',
      '*.config.{js,mjs,ts}',
      // Vendored, unmodified third-party 8th Wall engine (minified / git-lfs).
      // Not ours to lint — mirrors the .prettierignore carve-out.
      'public/vendor/**',
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      '@typescript-eslint/no-unused-expressions': 'off',
    },
  },
];

export default eslintConfig;
