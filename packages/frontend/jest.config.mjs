import nextJest from 'next/jest.js';

const createJestConfig = nextJest({
  dir: './',
});

// ESM packages that Jest must transform (not ignore)
const esmPackages = [
  'wagmi',
  '@wagmi',
  '@rainbow-me',
  'viem',
  '@tanstack',
  '@noble',
  '@coinbase',
  '@walletconnect',
  '@apollo',
  'graphql',
  'cuer',
  'qr',
  '@gemini-wallet',
  'porto',
  '@mapbox',
].join('|');

const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jest-environment-jsdom',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^wagmi/chains$': '<rootDir>/src/__mocks__/wagmiChains.ts',
    '^wagmi$': '<rootDir>/src/__mocks__/wagmi.ts',
    '^@wagmi/core$': '<rootDir>/src/__mocks__/wagmiCore.ts',
    '^@rainbow-me/rainbowkit$': '<rootDir>/src/__mocks__/rainbowkit.ts',
    '^@rainbow-me/rainbowkit/wallets$': '<rootDir>/src/__mocks__/rainbowkitWallets.ts',
    '^react-map-gl/maplibre$': '<rootDir>/src/__mocks__/react-map-gl/maplibre.js',
    '^maplibre-gl/dist/maplibre-gl\\.css$': '<rootDir>/src/__mocks__/maplibreGlCss.js',
    '^@deck\\.gl/layers$': '<rootDir>/src/__mocks__/@deck.gl/layers.ts',
    '^@deck\\.gl/mapbox$': '<rootDir>/src/__mocks__/@deck.gl/mapbox.ts',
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

// next/jest generates transformIgnorePatterns for pnpm that only allow 'geist' through.
// We post-process to also allow wagmi/viem and their ESM dependency tree.
// In .pnpm dirs, scoped packages use '+' separator (@wagmi/core → @wagmi+core),
// so the boundary after package name must be [@+], not just @.
export default async function jestConfig() {
  const config = await makeConfig();
  const allPackages = `geist|${esmPackages}`;
  config.transformIgnorePatterns = config.transformIgnorePatterns.map((p) => {
    if (p.includes('.pnpm/(?!')) {
      return `/node_modules/.pnpm/(?!(${allPackages})[@+])`;
    }
    return p.replace('(geist)', `(${allPackages})`);
  });
  return config;
}
