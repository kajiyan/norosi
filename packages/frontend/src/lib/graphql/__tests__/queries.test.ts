import { DocumentNode, OperationDefinitionNode, VariableDefinitionNode } from 'graphql';
import {
  SEARCH_TOKENS_BY_H3_LOW_ZOOM,
  SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM,
  SEARCH_TOKENS_BY_H3_HIGH_ZOOM,
  SEARCH_RECENT_MINTS_BY_H3,
  GET_H3_CELL_DETAILS,
  GET_TOKEN_ACTIVITY,
  getH3QueryForZoom,
} from '../queries';

/** Find the OperationDefinition in a document (fragments may precede it) */
function getOperationDef(doc: DocumentNode): OperationDefinitionNode {
  const def = doc.definitions.find((d) => d.kind === 'OperationDefinition');
  if (!def) throw new Error('No OperationDefinition found');
  return def as OperationDefinitionNode;
}

describe('GraphQL Queries', () => {
  describe('Zoom-adaptive queries', () => {
    describe('SEARCH_TOKENS_BY_H3_LOW_ZOOM', () => {
      it('should be a valid GraphQL query', () => {
        expect(SEARCH_TOKENS_BY_H3_LOW_ZOOM).toEqual(
          expect.objectContaining({
            kind: 'Document',
            definitions: expect.any(Array),
          }),
        );
      });

      it('should have the correct query name', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_LOW_ZOOM);
        expect(def.name?.value).toBe('SearchTokensByH3LowZoom');
      });

      it('should only require r6 variables', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_LOW_ZOOM);
        const varNames = def.variableDefinitions?.map(
          (v: VariableDefinitionNode) => v.variable.name.value,
        );
        expect(varNames).toEqual(['h3r6', 'sinceTime']);
      });

      it('should query recentByR6 and establishedByR6', () => {
        const queryString = SEARCH_TOKENS_BY_H3_LOW_ZOOM.loc?.source.body || '';
        expect(queryString).toContain('recentByR6: tokens');
        expect(queryString).toContain('establishedByR6: tokens');
        expect(queryString).toContain('h3r6_in: $h3r6');
      });
    });

    describe('SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM', () => {
      it('should have the correct query name', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM);
        expect(def.name?.value).toBe('SearchTokensByH3MediumZoom');
      });

      it('should require r6 and r8 variables', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM);
        const varNames = def.variableDefinitions?.map(
          (v: VariableDefinitionNode) => v.variable.name.value,
        );
        expect(varNames).toEqual(['h3r6', 'h3r8', 'sinceTime']);
      });

      it('should query both r6 and r8 with 2-slot strategy', () => {
        const queryString = SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM.loc?.source.body || '';
        expect(queryString).toContain('recentByR6: tokens');
        expect(queryString).toContain('establishedByR6: tokens');
        expect(queryString).toContain('recentByR8: tokens');
        expect(queryString).toContain('establishedByR8: tokens');
      });
    });

    describe('SEARCH_TOKENS_BY_H3_HIGH_ZOOM', () => {
      it('should have the correct query name', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_HIGH_ZOOM);
        expect(def.name?.value).toBe('SearchTokensByH3HighZoom');
      });

      it('should require all 4 resolution variables', () => {
        const def = getOperationDef(SEARCH_TOKENS_BY_H3_HIGH_ZOOM);
        const varNames = def.variableDefinitions?.map(
          (v: VariableDefinitionNode) => v.variable.name.value,
        );
        expect(varNames).toEqual(['h3r6', 'h3r8', 'h3r10', 'h3r12', 'sinceTime']);
      });

      it('should query all resolutions with 2-slot strategy', () => {
        const queryString = SEARCH_TOKENS_BY_H3_HIGH_ZOOM.loc?.source.body || '';
        expect(queryString).toContain('recentByR6: tokens');
        expect(queryString).toContain('establishedByR6: tokens');
        expect(queryString).toContain('recentByR8: tokens');
        expect(queryString).toContain('establishedByR8: tokens');
        expect(queryString).toContain('recentByR10: tokens');
        expect(queryString).toContain('establishedByR10: tokens');
        expect(queryString).toContain('recentByR12: tokens');
        expect(queryString).toContain('establishedByR12: tokens');
      });
    });

    describe('All zoom queries include globalStats', () => {
      it.each([
        ['LOW_ZOOM', SEARCH_TOKENS_BY_H3_LOW_ZOOM],
        ['MEDIUM_ZOOM', SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM],
        ['HIGH_ZOOM', SEARCH_TOKENS_BY_H3_HIGH_ZOOM],
      ])('%s should include globalStats', (_, query) => {
        const queryString = query.loc?.source.body || '';
        expect(queryString).toContain('globalStats');
        expect(queryString).toContain('totalTokens');
        expect(queryString).toContain('totalUsers');
        expect(queryString).toContain('totalTrees');
      });
    });
  });

  describe('getH3QueryForZoom', () => {
    it('should return LOW_ZOOM config for zoom < 10', () => {
      const config = getH3QueryForZoom(8);
      expect(config.query).toBe(SEARCH_TOKENS_BY_H3_LOW_ZOOM);
      expect(config.resolutionAliases).toEqual(['recentByR6', 'establishedByR6']);
    });

    it('should return MEDIUM_ZOOM config for 10 <= zoom < 14', () => {
      const config = getH3QueryForZoom(12);
      expect(config.query).toBe(SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM);
      expect(config.resolutionAliases).toEqual([
        'recentByR6',
        'establishedByR6',
        'recentByR8',
        'establishedByR8',
      ]);
    });

    it('should return HIGH_ZOOM config for zoom >= 14', () => {
      const config = getH3QueryForZoom(16);
      expect(config.query).toBe(SEARCH_TOKENS_BY_H3_HIGH_ZOOM);
      expect(config.resolutionAliases).toEqual([
        'recentByR6',
        'establishedByR6',
        'recentByR8',
        'establishedByR8',
        'recentByR10',
        'establishedByR10',
        'recentByR12',
        'establishedByR12',
      ]);
    });

    it('should provide fallback empty strings for empty cell arrays', () => {
      const config = getH3QueryForZoom(16);
      const variables = config.getVariables({ r6: [], r8: [], r10: [], r12: [] }, '0');
      expect(variables.h3r6).toEqual(['']);
      expect(variables.h3r8).toEqual(['']);
      expect(variables.h3r10).toEqual(['']);
      expect(variables.h3r12).toEqual(['']);
    });

    it('should pass through non-empty cell arrays', () => {
      const config = getH3QueryForZoom(16);
      const cells = { r6: ['cell-a'], r8: ['cell-b'], r10: ['cell-c'], r12: ['cell-d'] };
      const variables = config.getVariables(cells, '0');
      expect(variables.h3r6).toEqual(['cell-a']);
      expect(variables.h3r8).toEqual(['cell-b']);
      expect(variables.h3r10).toEqual(['cell-c']);
      expect(variables.h3r12).toEqual(['cell-d']);
    });
  });

  describe('SEARCH_RECENT_MINTS_BY_H3', () => {
    it('should be a valid GraphQL query', () => {
      expect(SEARCH_RECENT_MINTS_BY_H3).toEqual(
        expect.objectContaining({
          kind: 'Document',
          definitions: expect.any(Array),
        }),
      );
    });

    it('should have the correct query name', () => {
      const def = getOperationDef(SEARCH_RECENT_MINTS_BY_H3);
      expect(def.name?.value).toBe('SearchRecentMintsByH3');
    });

    it('should query mintEvents with H3 filtering', () => {
      const queryString = SEARCH_RECENT_MINTS_BY_H3.loc?.source.body || '';
      expect(queryString).toContain('mintEvents');
      expect(queryString).toContain('h3r6_in: $h3r6');
      expect(queryString).toContain('orderBy: timestamp');
      expect(queryString).toContain('orderDirection: desc');
    });

    it('should include current H3 fields (r6, r8, r10, r12)', () => {
      const queryString = SEARCH_RECENT_MINTS_BY_H3.loc?.source.body || '';
      expect(queryString).toContain('h3r6');
      expect(queryString).toContain('h3r8');
      expect(queryString).toContain('h3r10');
      expect(queryString).toContain('h3r12');
    });
  });

  describe('GET_H3_CELL_DETAILS', () => {
    it('should be a valid GraphQL query', () => {
      expect(GET_H3_CELL_DETAILS).toEqual(
        expect.objectContaining({
          kind: 'Document',
          definitions: expect.any(Array),
        }),
      );
    });

    it('should have the correct query name', () => {
      const def = getOperationDef(GET_H3_CELL_DETAILS);
      expect(def.name?.value).toBe('GetH3CellDetails');
    });

    it('should filter by exact h3r12 value', () => {
      const queryString = GET_H3_CELL_DETAILS.loc?.source.body || '';
      expect(queryString).toContain('h3r12: $h3r12');
    });

    it('should include reference fields', () => {
      const queryString = GET_H3_CELL_DETAILS.loc?.source.body || '';
      expect(queryString).toContain('referringTo');
      expect(queryString).toContain('referredBy');
      expect(queryString).toContain('isInitialReference');
    });
  });

  describe('GET_TOKEN_ACTIVITY', () => {
    it('should have the correct query name', () => {
      const def = getOperationDef(GET_TOKEN_ACTIVITY);
      expect(def.name?.value).toBe('GetTokenActivity');
    });

    it('should alias the top-level transfers entity as transferEvents (schema fix)', () => {
      // The schema exposes transferEvents only as a Token-derived field (@derivedFrom);
      // the top-level entity query is transfers. We alias it so the hook shape is unchanged.
      const queryString = GET_TOKEN_ACTIVITY.loc?.source.body || '';
      expect(queryString).toContain('transferEvents: transfers(');
    });

    it('should NOT query a bare top-level transferEvents( field (regression)', () => {
      // A root-level transferEvents(...) fails with "Type Query has no field transferEvents",
      // which the UI silently mis-rendered as "No activity found".
      const queryString = GET_TOKEN_ACTIVITY.loc?.source.body || '';
      expect(queryString).not.toContain('transferEvents(');
    });

    it('should still query mintEvents for this token', () => {
      const queryString = GET_TOKEN_ACTIVITY.loc?.source.body || '';
      expect(queryString).toContain('mintEvents(where: { tokenId: $tokenId }');
    });

    it('should filter transfers by tokenId, newest first', () => {
      const queryString = GET_TOKEN_ACTIVITY.loc?.source.body || '';
      expect(queryString).toContain('where: { tokenId: $tokenId }');
      expect(queryString).toContain('orderBy: timestamp');
      expect(queryString).toContain('orderDirection: desc');
    });
  });

  describe('Query Validation', () => {
    it('should use proper GraphQL syntax', () => {
      const queries = [
        SEARCH_TOKENS_BY_H3_LOW_ZOOM,
        SEARCH_TOKENS_BY_H3_MEDIUM_ZOOM,
        SEARCH_TOKENS_BY_H3_HIGH_ZOOM,
        SEARCH_RECENT_MINTS_BY_H3,
        GET_H3_CELL_DETAILS,
        GET_TOKEN_ACTIVITY,
      ];

      queries.forEach((query) => {
        expect(query.kind).toBe('Document');
        const opDef = getOperationDef(query);
        expect(opDef.kind).toBe('OperationDefinition');
        expect(opDef.operation).toBe('query');
      });
    });
  });
});
