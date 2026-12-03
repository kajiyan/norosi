import dynamic from 'next/dynamic';

// One import site for the wrapper and the preload, so both load the same chunk (two
// `import('./Norosi2D')` expressions can each get their own chunk).
const loadNorosi2D = () => import('./Norosi2D');

// Paper.js touches `window` at import time: client only. The one wrapper for every
// consumer (mint and relay dialogs, result card, item page).
export const LazyNorosi2D = dynamic(() => loadNorosi2D().then((mod) => mod.Norosi2D), {
  ssr: false,
});

/**
 * Starts downloading the smoke ahead of a dialog that will show it (e.g. once a smoke is
 * selected on the map, before the relay dialog opens), so its fade-in and the relay slide
 * don't wait on the network. LazyNorosi2D's load then resolves at once. A failed preload
 * is ignored: the dialog's own load tries again.
 */
export function preloadNorosi2D(): void {
  loadNorosi2D().catch(() => {});
}
