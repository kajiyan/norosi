import '@testing-library/jest-dom';
import { TextEncoder, TextDecoder } from 'util';

// Polyfill TextEncoder/TextDecoder for jsdom (required by wagmi/viem)
global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;

// Setup test environment variables
process.env.NEXT_PUBLIC_NETWORK = 'amoy';
process.env.NEXT_PUBLIC_AMOY_SUBGRAPH_URL =
  'https://api.studio.thegraph.com/query/1754823/norosi-dev/v4.2';
// Rate-limit subjects are keyed hashes derived from JWT_SECRET; without one every
// rate-limited route fails closed (503). Tests that need it missing delete it themselves.
process.env.JWT_SECRET ??= 'jest-only-jwt-secret-at-least-32-characters';

// jsdom-only setup. Tests that opt into `@jest-environment node` (e.g. those
// importing `next/server`) skip this block so they don't crash on `window`.
if (typeof window !== 'undefined') {
  // Mock matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: jest.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });

  // Mock IntersectionObserver
  global.IntersectionObserver = class IntersectionObserver {
    constructor() {}
    disconnect() {}
    observe() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
  };

  // Mock window.location (required for LocationBased component tests)
  // Make it mutable so tests can modify hostname
  delete window.location;
  window.location = { hostname: 'localhost' };

  // Mock isSecureContext (required for LocationBased component tests)
  // Make it mutable so tests can modify the value
  delete window.isSecureContext;
  window.isSecureContext = true;
}

// Every RTL render/renderHook runs inside NextIntlClientProvider with the English
// client catalog (the same subset the app sends), so components can use next-intl hooks
// and tests keep asserting today's English copy. A missing key throws.
jest.mock('@testing-library/react', () => {
  const rtl = jest.requireActual('@testing-library/react');
  const React = jest.requireActual('react');
  const { NextIntlClientProvider } = jest.requireActual('next-intl');
  const { clientMessages } = jest.requireActual('./src/i18n/messages');
  const messages = clientMessages('en');
  const withIntl = (Wrapper) =>
    function IntlWrapper({ children }) {
      return React.createElement(
        NextIntlClientProvider,
        {
          locale: 'en',
          messages,
          timeZone: 'UTC',
          onError: (error) => {
            throw error;
          },
        },
        Wrapper ? React.createElement(Wrapper, null, children) : children,
      );
    };
  return {
    ...rtl,
    render: (ui, options = {}) =>
      rtl.render(ui, { ...options, wrapper: withIntl(options.wrapper) }),
    renderHook: (callback, options = {}) =>
      rtl.renderHook(callback, { ...options, wrapper: withIntl(options.wrapper) }),
  };
});

// Jest resolves next-intl/server's non-RSC build, whose functions throw. Server code
// (generateMetadata) gets the real catalogs instead: getTranslations honours
// { locale, namespace } and defaults to English, like the wrapper above. A missing key
// throws.
jest.mock('next-intl/server', () => {
  const { createTranslator } = jest.requireActual('next-intl');
  const { catalogs } = jest.requireActual('./src/i18n/messages');
  const { defaultLocale } = jest.requireActual('./src/i18n/config');
  return {
    ...jest.requireActual('next-intl/server'),
    getLocale: async () => defaultLocale,
    getTranslations: async (opts) => {
      const { locale = defaultLocale, namespace } =
        typeof opts === 'string' ? { namespace: opts } : (opts ?? {});
      return createTranslator({
        locale,
        messages: catalogs[locale],
        namespace,
        onError: (error) => {
          throw error;
        },
      });
    },
  };
});

// Sensor mocks are now included directly in individual test files
