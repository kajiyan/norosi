// TypeScript 6.0 introduced TS2882 — side-effect imports of `.css` files
// require an explicit module declaration. Without this, every
// `import './Foo.css'` and every `import 'pkg/styles.css'` raises:
//   error TS2882: Cannot find module or type declarations for
//   side-effect import of 'X.css'.
//
// This wildcard declaration is the standard Next.js / bundler pattern
// for CSS-as-side-effect imports. The bundler (Next.js' swc / Webpack)
// handles the actual CSS loading at build time; TypeScript only needs to
// know the import resolves to *something*.
declare module '*.css';

// swiper exports virtual entry points like 'swiper/css/virtual' without a
// file extension; declare them so side-effect imports type-check.
declare module 'swiper/css';
declare module 'swiper/css/*';
