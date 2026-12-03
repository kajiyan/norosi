import Link from 'next/link';
import './globals.css';

/**
 * 404 for requests that never reach a locale: the proxy skips dotted paths, so e.g.
 * /collection.png lands here. The root layout is a pass-through, so this page renders
 * its own <html>; the copy is static and bilingual because no locale is known.
 */
export default function RootNotFound() {
  return (
    <html lang="ja">
      <body className="antialiased">
        <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-stone-100 px-4 text-center text-stone-600">
          <h1 className="text-[20px] font-bold leading-none text-stone-800">404</h1>
          <p className="text-sm">ページが見つかりませんでした。</p>
          <p lang="en" className="text-sm">
            This page could not be found.
          </p>
          <Link href="/" className="text-sm underline underline-offset-2">
            NOROSI
          </Link>
        </main>
      </body>
    </html>
  );
}
