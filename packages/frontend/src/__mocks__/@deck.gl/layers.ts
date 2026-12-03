export const LineLayer = jest.fn().mockImplementation(() => ({ id: 'test-layer' }));
// Keeps its props so a test can check what the factory asked for (deck.gl's own defaults
// are not applied: an unset prop stays undefined)
export const PathLayer = jest
  .fn()
  .mockImplementation((props: { id?: string }) => ({ id: props?.id ?? 'test-path-layer', props }));
export const ScatterplotLayer = jest.fn().mockImplementation(() => ({
  id: 'test-scatterplot-layer',
}));
