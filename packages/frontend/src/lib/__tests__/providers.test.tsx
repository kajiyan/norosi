import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { Providers } from '../providers';

// wagmi is globally mocked via moduleNameMapper → src/__mocks__/wagmi.ts

// Mock @tanstack/react-query
jest.mock('@tanstack/react-query', () => ({
  QueryClient: jest.fn(),
  QueryClientProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Mock @rainbow-me/rainbowkit (records its props)
const mockRainbowKitProvider = jest.fn(({ children }: { children: React.ReactNode }) => (
  <div>{children}</div>
));
jest.mock('@rainbow-me/rainbowkit', () => ({
  RainbowKitProvider: (props: { children: React.ReactNode }) => mockRainbowKitProvider(props),
}));

// Mock react-redux
jest.mock('react-redux', () => ({
  Provider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useDispatch: jest.fn(() => jest.fn()),
  useSelector: jest.fn(() => ({})),
}));

// Mock store
jest.mock('../store', () => ({
  store: {},
}));

// Mock wagmi config
jest.mock('../wagmi', () => ({
  config: {},
}));

describe('プロバイダー', () => {
  it('子要素が正しくレンダリングされる', () => {
    render(
      <Providers>
        <div data-testid="test-child">Test Content</div>
      </Providers>,
    );

    const testChild = screen.getByTestId('test-child');
    expect(testChild).toBeInTheDocument();
    expect(testChild).toHaveTextContent('Test Content');
  });

  it('子要素が必要な全てのプロバイダーでラップされる', () => {
    const { container } = render(
      <Providers>
        <div>Child Component</div>
      </Providers>,
    );

    // Check that the component renders without errors
    expect(container.firstChild).toBeInTheDocument();
  });

  it.each([
    ['ja', 'ja-JP'],
    ['en', 'en-US'],
  ] as const)('RainbowKit にアプリの言語 %s を %s として渡す', (locale, rainbowKitLocale) => {
    render(
      <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
        <Providers>
          <div />
        </Providers>
      </NextIntlClientProvider>,
    );

    expect(mockRainbowKitProvider).toHaveBeenLastCalledWith(
      expect.objectContaining({ locale: rainbowKitLocale }),
    );
  });
});
