import nextJest from 'next/jest.js';

const createJestConfig = nextJest({
  dir: './',
});

// ESM-only packages Jest must transform instead of ignore (next-intl and its runtime
// dependencies). wagmi, RainbowKit and friends are replaced by moduleNameMapper mocks.
const esmPackages = ['next-intl', 'use-intl', 'intl-messageformat', 'icu-minify', '@formatjs'];

const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jest-environment-jsdom',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^wagmi$': '<rootDir>/src/__mocks__/wagmi.ts',
    '^@wagmi/core$': '<rootDir>/src/__mocks__/wagmiCore.ts',
    '^@rainbow-me/rainbowkit$': '<rootDir>/src/__mocks__/rainbowkit.ts',
    '^@rainbow-me/rainbowkit/wallets$': '<rootDir>/src/__mocks__/rainbowkitWallets.ts',
    '^react-map-gl/maplibre$': '<rootDir>/src/__mocks__/react-map-gl/maplibre.js',
    '^maplibre-gl/dist/maplibre-gl\\.css$': '<rootDir>/src/__mocks__/maplibreGlCss.js',
    '^@deck\\.gl/layers$': '<rootDir>/src/__mocks__/@deck.gl/layers.ts',
    '^@deck\\.gl/mapbox$': '<rootDir>/src/__mocks__/@deck.gl/mapbox.ts',
    '^@deck\\.gl/extensions$': '<rootDir>/src/__mocks__/@deck.gl/extensions.ts',
  },
  testPathIgnorePatterns: ['/node_modules/', '/.next/', '/e2e/'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx'],
  collectCoverageFrom: [
    'src/**/*.{js,jsx,ts,tsx}',
    '!src/**/*.d.ts',
    '!src/**/*.stories.{js,jsx,ts,tsx}',
    '!src/**/index.ts',
    '!src/app/api/**/*',
  ],
};

const makeConfig = createJestConfig(customJestConfig);

// next/jest only lets its own packages (geist, next/dist/client, …) through. Rebuild
// both node_modules patterns with ours added — plain layout `node_modules/<name>/` and
// the pnpm store `.pnpm/<name with / as +>@<version>` (scoped names continue with '+').
export default async function jestConfig() {
  const config = await makeConfig();
  const packages = [
    'geist',
    'next/dist/client',
    'next/dist/shared/lib',
    'next/src/client',
    'next/src/shared/lib',
    ...esmPackages,
  ];
  const escape = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const plain = packages.map(escape).join('|');
  const store = packages.map((name) => escape(name.replaceAll('/', '+'))).join('|');
  config.transformIgnorePatterns = [
    `/node_modules/(?!\\.pnpm)(?!(${plain})/)`,
    `/node_modules/\\.pnpm/(?!(${store})[@+])`,
    ...config.transformIgnorePatterns.filter((pattern) => !pattern.includes('node_modules')),
  ];
  return config;
}
