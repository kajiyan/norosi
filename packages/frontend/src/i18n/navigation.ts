import { createNavigation } from 'next-intl/navigation';
import { routing } from './routing';

/**
 * Locale-aware replacements for next/link and next/navigation: links and `useRouter`
 * keep the current locale's prefix, and usePathname returns the path without it.
 * `getPathname` localizes a path for hard navigations and plain anchors; `redirect`
 * (temporary, 307) takes `{ href, locale }` and localizes the same way.
 */
export const { Link, usePathname, useRouter, getPathname, redirect } = createNavigation(routing);
