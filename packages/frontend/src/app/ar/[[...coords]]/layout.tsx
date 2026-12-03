import type { Metadata, Viewport } from 'next';

// Keep the AR surface out of search results on every environment (user
// decision, 2026-07-07): the route is a camera-permission-gated AR surface
// with no standalone content value — it must never accrue search entries.
// Rendered as `<meta name="robots" content="noindex, nofollow">`;
// next.config.ts adds the equivalent `X-Robots-Tag` response header as the
// second layer. Deliberately NOT blocked via robots.txt — crawlers must be
// able to fetch the page to see the noindex.
// (This route lived at /ar8 during the 8th Wall migration and was renamed
// back to /ar once the ONNX route was retired; /ar8 now redirects here.)
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Full-bleed AR viewport (notch-safe), no zoom.
export const viewport: Viewport = {
  viewportFit: 'cover',
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#0a0a0a',
};

export default function ArLayout({ children }: { children: React.ReactNode }) {
  return children;
}
