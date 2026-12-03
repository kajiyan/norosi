/**
 * 地図の GPS ボタンが位置情報を取れなかったときのトースト（permission-ambiguous）。
 * 環境ごとの設定先の案内が、前の文といっしょに1つのメッセージとして出ることを確かめる。
 * 英語は utils/locationGuidance.ts の {hint} を連結していたころと1文字も変わらない。
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { NextIntlClientProvider } from 'next-intl';
import { clientMessages } from '@/i18n/messages';
import { createTestStore } from '@/test-utils/createTestStore';
import { ToastProvider } from '@/components/ui/Toast';
import MapComponent from '../MapComponent';

// MapComponent.integration.test.tsx と同じ依存のモック
jest.mock('@apollo/client', () => ({
  ...jest.requireActual('@apollo/client'),
  useQuery: jest.fn(() => ({ data: undefined, loading: false, error: undefined })),
  useLazyQuery: jest.fn(() => [jest.fn(), { data: undefined, loading: false, error: undefined }]),
  gql: jest.fn((strings: TemplateStringsArray) => strings[0]),
}));
jest.mock('@apollo/client/react', () => ({
  ...jest.requireActual('@apollo/client/react'),
  useQuery: jest.fn(() => ({ data: undefined, loading: false, error: undefined })),
  useLazyQuery: jest.fn(() => [jest.fn(), { data: undefined, loading: false, error: undefined }]),
}));
jest.mock('../NFTConnectionLines', () => ({
  createNFTConnectionLines: () => null,
  createSignalConnectionPaths: () => null,
}));
jest.mock('@/hooks/useNFTMapViewport', () => ({
  useNFTMapViewport: () => ({ onViewportChange: jest.fn() }),
}));

const IOS_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const IOS_CHROME_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0 Mobile/15E148 Safari/604.1';
const JSDOM_UA = window.navigator.userAgent;
// Since iOS 26 the OS version in Safari's UA is frozen (18_6); Version/NN is Safari's.
const IOS_SAFARI_27_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const MAC_SAFARI_26_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

const setIdentity = (vendor: string, userAgent: string) => {
  Object.defineProperty(window.navigator, 'vendor', { configurable: true, value: vendor });
  Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: userAgent });
};

const EN_LEAD = "Location access wasn't granted. Tap the GPS button to retry. ";
const JA_LEAD =
  '位置情報の利用が許可されませんでした。GPSボタンをタップして、もう一度お試しください。';

const CASES = [
  [
    'iOS Safari 27',
    'Apple Computer, Inc.',
    IOS_SAFARI_27_UA,
    'If no prompt appears, enable Safari Websites in iPhone Location Services.',
    '確認が表示されない場合は、iPhoneの「位置情報サービス」で「Safariのウェブサイト」を許可してください。',
  ],
  [
    'iOS Safari 26',
    'Apple Computer, Inc.',
    IOS_SAFARI_UA,
    'If no prompt appears, enable Safari Websites in iPhone Location Services.',
    '確認が表示されない場合は、iPhoneの「位置情報サービス」で「SafariのWebサイト」を許可してください。',
  ],
  [
    'iOS の他ブラウザ (CriOS)',
    'Google Inc.',
    IOS_CHROME_UA,
    "If no prompt appears, check this site's permission in your browser and enable your browser in iPhone Location Services.",
    '確認が表示されない場合は、ブラウザでこのサイトの位置情報の設定を確かめ、iPhoneの「位置情報サービス」でもブラウザを許可してください。',
  ],
  [
    'macOS Safari (jsdom 既定。版が読めないので最新の表記)',
    'Apple Computer, Inc.',
    JSDOM_UA,
    'If no prompt appears, check Safari > Settings > Websites > Location.',
    '確認が表示されない場合は、「Safari」＞「設定」＞「ウェブサイト」＞「位置情報」を確かめてください。',
  ],
  [
    'macOS Safari 26',
    'Apple Computer, Inc.',
    MAC_SAFARI_26_UA,
    'If no prompt appears, check Safari > Settings > Websites > Location.',
    '確認が表示されない場合は、「Safari」＞「設定」＞「Webサイト」＞「位置情報」を確かめてください。',
  ],
  [
    'その他環境',
    'Google Inc.',
    JSDOM_UA,
    "If no prompt appears, enable location for this site in your browser's site settings.",
    '確認が表示されない場合は、ブラウザのサイト設定で、このサイトの位置情報を許可してください。',
  ],
] as const;

describe('MapComponent: GPS ボタンの permission-ambiguous トースト', () => {
  beforeEach(() => {
    // code 1（PERMISSION_DENIED）。Apple の環境と Permissions API のない jsdom では
    // どちらも permission-ambiguous に分類される
    Object.defineProperty(window.navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_ok: unknown, fail: (error: { code: number }) => void) =>
          fail({ code: 1 }),
      },
    });
  });

  afterEach(() => {
    delete (window.navigator as { geolocation?: unknown }).geolocation;
    setIdentity('Apple Computer, Inc.', JSDOM_UA);
  });

  const clickGps = (locale: 'en' | 'ja') => {
    render(
      <NextIntlClientProvider locale={locale} messages={clientMessages(locale)}>
        <Provider store={createTestStore()}>
          <ToastProvider>
            <MapComponent />
          </ToastProvider>
        </Provider>
      </NextIntlClientProvider>,
    );
    const name = locale === 'ja' ? '現在地を取得' : 'Get current GPS location';
    fireEvent.click(screen.getByRole('button', { name }));
  };

  it.each(CASES)('%s: 英語は連結していたころと同じ', async (_, vendor, userAgent, enHint) => {
    setIdentity(vendor, userAgent);
    clickGps('en');

    expect(await screen.findByRole('alert')).toHaveTextContent(EN_LEAD + enHint);
  });

  it.each(CASES)(
    'ja %s: 設定先の案内まで日本語で出す',
    async (_, vendor, userAgent, _en, jaHint) => {
      setIdentity(vendor, userAgent);
      clickGps('ja');

      expect(await screen.findByRole('alert')).toHaveTextContent(JA_LEAD + jaHint);
    },
  );
});
