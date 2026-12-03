// The real root layout is app/[locale]/layout.tsx: it owns <html lang>, fonts and
// providers. Next requires a layout file here, so this one passes children through.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
