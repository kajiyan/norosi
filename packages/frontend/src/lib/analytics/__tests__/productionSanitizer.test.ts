import {
  PRODUCTION_ANALYTICS_ORIGIN,
  isProductionAnalyticsHost,
  sanitizeProductionRoute,
  sanitizeReferrer,
  normalizeErrorType,
  normalizeWalletType,
  normalizeNetwork,
  normalizeMapErrorComponent,
} from '../productionSanitizer';

const ADDR = '0x1111111111111111111111111111111111111111';

describe('isProductionAnalyticsHost (the production boundary itself)', () => {
  it.each([
    ['norosi.xyz', true],
    ['www.norosi.xyz', true],
    ['norosi.xyz.example.com', false],
    ['notnorosi.xyz', false],
  ])('%s → %s', (hostname, expected) => {
    expect(isProductionAnalyticsHost(hostname)).toBe(expected);
  });
});

describe('sanitizeProductionRoute — fixed templates, fail-closed', () => {
  it.each([
    // [input pathname, expected pagePath, expected pageTitle]
    ['/', '/', 'Map'],
    ['/@35.681236,139.767125', '/', 'Map'],
    ['/@35.681236,139.767125,16z', '/', 'Map'], // zoom suffix
    ['/@35.6812,139.7671,14.37z', '/', 'Map'], // fractional zoom (map URL sync)
    ['/@-35.68,-139.76', '/', 'Map'], // negative coordinates
    ['/%4035.681236,139.767125', '/', 'Map'], // percent-encoded @
    ['/ar', '/ar', 'AR'],
    ['/ar/@35.68,139.76', '/ar', 'AR'],
    ['/ar/@35.68,139.76,12z', '/ar', 'AR'],
    ['/privacy', '/privacy', 'Privacy Policy'],
    ['/collection', '/collection', 'Collection'], // bare, no address
    [`/collection/${ADDR}`, '/collection/:address', 'Collection'],
    [`/item/polygon/${ADDR}/35678900001396789`, '/item/:chain/:contract/:token', 'Item'],
    [`/history/polygon/${ADDR}/tree_1`, '/history/:chain/:contract/:tree', 'History'],
    ['/collection/', '/collection', 'Collection'], // trailing slash normalized
    // Locale-prefixed URLs keep the prefix so reports can split by language.
    ['/ja', '/ja', 'Map'],
    ['/en/', '/en', 'Map'],
    ['/ja/@35.68,139.76,16z', '/ja', 'Map'],
    ['/ja/ar/@35.68,139.76', '/ja/ar', 'AR'],
    ['/en/privacy', '/en/privacy', 'Privacy Policy'],
    [`/ja/item/polygon/${ADDR}/123`, '/ja/item/:chain/:contract/:token', 'Item'],
  ])('%s → %s (%s)', (input, pagePath, pageTitle) => {
    expect(sanitizeProductionRoute(input)).toEqual({ pagePath, pageTitle });
  });

  it.each([
    ['/unknown-route'],
    ['/@garbage,notcoords'], // malformed coords segment
    ['/ar/not-coords'],
    ['/collection/not-an-address'], // wallet segment fails validation
    [`/item/polygon/${ADDR}/notdigits`], // token segment fails validation
    [`/item/polygon/short/123`], // contract fails validation
    ['/history/polygon/0xzz/tree'],
    ['/%E0%A4%A'], // undecodable percent-encoding
    ['/ja/unknown-route'], // a locale prefix does not rescue an unknown route
    ['/jax'], // not a locale segment
    ['relative-not-rooted'],
    [''],
  ])('fail-closed: %s → /other', (input) => {
    expect(sanitizeProductionRoute(input)).toEqual({ pagePath: '/other', pageTitle: 'Other' });
  });

  it('strips query strings and hashes defensively', () => {
    expect(sanitizeProductionRoute('/privacy?tokenId=123#frag')).toEqual({
      pagePath: '/privacy',
      pageTitle: 'Privacy Policy',
    });
    expect(sanitizeProductionRoute('/@35.6,139.7?ref=abc')).toEqual({
      pagePath: '/',
      pageTitle: 'Map',
    });
  });
});

describe('sanitizeReferrer', () => {
  it('same-origin referrer → canonical origin + route template (no coordinates)', () => {
    expect(sanitizeReferrer('https://norosi.xyz/@35.681236,139.767125,16z')).toBe(
      `${PRODUCTION_ANALYTICS_ORIGIN}/`,
    );
    expect(sanitizeReferrer(`https://www.norosi.xyz/item/polygon/${ADDR}/123?x=1#y`)).toBe(
      `${PRODUCTION_ANALYTICS_ORIGIN}/item/:chain/:contract/:token`,
    );
    expect(sanitizeReferrer('https://norosi.xyz/ja/@35.68,139.76')).toBe(
      `${PRODUCTION_ANALYTICS_ORIGIN}/ja`,
    );
  });

  it('external referrer → origin only (path/query/hash dropped)', () => {
    expect(sanitizeReferrer('https://example.com/articles/nft?user=123#top')).toBe(
      'https://example.com',
    );
  });

  it('empty or invalid referrer → empty string', () => {
    expect(sanitizeReferrer('')).toBe('');
    expect(sanitizeReferrer('not a url')).toBe('');
  });
});

describe('value normalization (fixed enums; unknown → other)', () => {
  it('error_type keeps known MintingErrorCodes, folds the rest', () => {
    expect(normalizeErrorType('WALLET_REJECTED')).toBe('WALLET_REJECTED');
    expect(normalizeErrorType('TIMEOUT')).toBe('TIMEOUT');
    expect(normalizeErrorType('AUTH_REQUIRED')).toBe('AUTH_REQUIRED');
    expect(normalizeErrorType('AUTH_UNAVAILABLE')).toBe('AUTH_UNAVAILABLE');
    expect(normalizeErrorType('WALLET_RESPONSE_LOST')).toBe('WALLET_RESPONSE_LOST');
    expect(normalizeErrorType('SIGNATURE_MALFORMED')).toBe('SIGNATURE_MALFORMED');
    expect(normalizeErrorType('TREE_FULL')).toBe('TREE_FULL');
    expect(normalizeErrorType('CONTRACT_PAUSED')).toBe('CONTRACT_PAUSED');
    expect(normalizeErrorType('Some raw Error: message with 0xabc and https://url')).toBe('other');
    expect(normalizeErrorType(undefined)).toBe('other');
  });

  it('wallet_type folds connector names into the fixed enum', () => {
    expect(normalizeWalletType('MetaMask')).toBe('metamask');
    expect(normalizeWalletType('WalletConnect')).toBe('walletconnect');
    expect(normalizeWalletType('baseAccount')).toBe('base_account');
    expect(normalizeWalletType('Base Account')).toBe('base_account');
    expect(normalizeWalletType('Safe')).toBe('safe');
    expect(normalizeWalletType('coinbaseWalletSDK')).toBe('other');
    expect(normalizeWalletType(`evil ${ADDR}`)).toBe('other');
  });

  it('network → polygon | other (no testnet values in production)', () => {
    expect(normalizeNetwork('polygon')).toBe('polygon');
    expect(normalizeNetwork('Polygon')).toBe('polygon');
    expect(normalizeNetwork('polygon_amoy')).toBe('other');
    expect(normalizeNetwork('Polygon Amoy')).toBe('other');
  });

  it('map_error.component keeps the fixed set, folds free text', () => {
    expect(normalizeMapErrorComponent('map')).toBe('map');
    expect(normalizeMapErrorComponent('connection')).toBe('connection');
    expect(normalizeMapErrorComponent('WebGL context lost at https://…')).toBe('other');
  });
});
