'use client';

import './globals.css';

/**
 * Last-resort error page, shown when the [locale] root layout itself fails. It replaces
 * the whole document and runs without providers, so the copy is static and bilingual.
 */
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="ja">
      <body className="antialiased">
        <main className="flex min-h-screen flex-col items-center justify-center gap-3 bg-stone-100 px-4 text-center text-stone-600">
          <h1 className="text-[20px] font-bold leading-none text-stone-800">
            うまく表示できませんでした
          </h1>
          <p lang="en" className="text-sm">
            This page couldn’t load.
          </p>
          <button
            type="button"
            onClick={() => reset()}
            className="text-sm underline underline-offset-2"
          >
            もう一度試す <span lang="en">/ Try again</span>
          </button>
        </main>
      </body>
    </html>
  );
}
