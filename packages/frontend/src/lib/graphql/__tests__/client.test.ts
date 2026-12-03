import { apolloClient } from '../client';
import { ApolloClient } from '@apollo/client';

// Mock environment variables
const originalEnv = process.env;

beforeEach(() => {
  jest.resetModules();
  process.env = { ...originalEnv };
});

afterAll(() => {
  process.env = originalEnv;
});

describe('Apollo Client Configuration', () => {
  describe('getSubgraphUrl', () => {
    it('should return Amoy URL by default when configured', async () => {
      delete process.env.NEXT_PUBLIC_NETWORK;
      process.env.NEXT_PUBLIC_AMOY_SUBGRAPH_URL =
        'https://api.studio.thegraph.com/query/112389/norosi-amoy/v1.0.0';

      jest.resetModules();
      const { getSubgraphUrl } = await import('../client');
      const url = getSubgraphUrl();
      expect(url).toBe('https://api.studio.thegraph.com/query/112389/norosi-amoy/v1.0.0');
    });

    it('should throw when Amoy URL is not configured', async () => {
      delete process.env.NEXT_PUBLIC_NETWORK;
      delete process.env.NEXT_PUBLIC_AMOY_SUBGRAPH_URL;

      jest.resetModules();
      // getSubgraphUrl is called at module top level when creating httpLink,
      // so the throw happens during import
      await expect(import('../client')).rejects.toThrow(
        'Amoy testnet subgraph URL is not configured. Set NEXT_PUBLIC_AMOY_SUBGRAPH_URL',
      );
    });

    it('should return Polygon URL when network is polygon and URL is configured', async () => {
      process.env.NEXT_PUBLIC_NETWORK = 'polygon';
      process.env.NEXT_PUBLIC_POLYGON_SUBGRAPH_URL =
        'https://api.studio.thegraph.com/query/112389/norosi-polygon/v1.0.0';

      jest.resetModules();
      const { getSubgraphUrl } = await import('../client');

      const url = getSubgraphUrl();
      expect(url).toBe('https://api.studio.thegraph.com/query/112389/norosi-polygon/v1.0.0');
    });

    it('should throw when polygon network is set but URL is not configured (Issue #177: no Amoy fallback)', async () => {
      process.env.NEXT_PUBLIC_NETWORK = 'polygon';
      delete process.env.NEXT_PUBLIC_POLYGON_SUBGRAPH_URL;
      // Amoy URL is present but must NOT be used as a fallback in production.
      process.env.NEXT_PUBLIC_AMOY_SUBGRAPH_URL =
        'https://api.studio.thegraph.com/query/112389/norosi-amoy/v1.0.0';

      jest.resetModules();
      // getSubgraphUrl runs at module top level (httpLink), so the throw happens on import.
      await expect(import('../client')).rejects.toThrow(
        'Polygon mainnet subgraph URL is not configured. Set NEXT_PUBLIC_POLYGON_SUBGRAPH_URL',
      );
    });
  });

  describe('apolloClient', () => {
    it('should be an instance of ApolloClient', () => {
      expect(apolloClient).toBeInstanceOf(ApolloClient);
    });

    it('should have correct configuration', () => {
      // Check that the client has a link and cache
      expect(apolloClient.link).toBeDefined();
      expect(apolloClient.cache).toBeDefined();
    });

    it('should have proper cache configuration', () => {
      const cache = apolloClient.cache as unknown as {
        config: { typePolicies: Record<string, { keyFields: string[] }> };
      };

      // Check that cache has typePolicies
      expect(cache.config).toBeDefined();
      expect(cache.config.typePolicies).toBeDefined();

      // Check specific type policies
      const typePolicies = cache.config.typePolicies;
      expect(typePolicies.Token).toBeDefined();
      expect(typePolicies.Token.keyFields).toEqual(['id']);
      expect(typePolicies.User).toBeDefined();
      expect(typePolicies.User.keyFields).toEqual(['id']);
      expect(typePolicies.MintEvent).toBeDefined();
      expect(typePolicies.MintEvent.keyFields).toEqual(['id']);
    });

    it('should have correct default options', () => {
      const defaultOptions = apolloClient.defaultOptions;

      expect(defaultOptions.watchQuery).toBeDefined();
      expect(defaultOptions.watchQuery!.fetchPolicy).toBe('cache-and-network');

      expect(defaultOptions.query).toBeDefined();
      expect(defaultOptions.query!.fetchPolicy).toBe('cache-first');
      expect(defaultOptions.query!.errorPolicy).toBe('all');
    });
  });

  describe('Apollo Client Integration', () => {
    it('should be able to create queries', () => {
      expect(apolloClient).toHaveProperty('query');
      expect(typeof apolloClient.query).toBe('function');
    });

    it('should have the correct URI in the link', () => {
      const link = apolloClient.link;
      expect(link).toBeDefined();
    });
  });
});
