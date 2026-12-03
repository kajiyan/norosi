// Keeps the real deck.gl core out of jsdom, like the layers / mapbox mocks
export const PathStyleExtension = jest
  .fn()
  .mockImplementation((opts: Record<string, boolean> = {}) => ({ opts }));
