/**
 * Recovery-guidance copy for geolocation permission failures.
 *
 * Deliberately separate from the permission-classification capability check
 * (`gpsUtils.canRefineGeolocationPermission`): whether the Permissions API is
 * trustworthy and which settings path to show a user are different concerns —
 * conflating them mis-guided macOS Safari and iOS third-party browsers. UA
 * sniffing here affects ONLY which help text is displayed, never whether
 * submission is allowed.
 */

export type LocationPlatform =
  | 'ios-safari'
  | 'ios-safari-26'
  | 'ios-browser'
  | 'macos-safari'
  | 'macos-safari-26'
  | 'generic';

/**
 * Safari 26 and earlier, whose settings differ from Safari 27: per-site settings sit under
 * the page menu's More, and the Japanese labels say Web where 27 says ウェブ. The UA's
 * Version/NN is Safari's major (the iOS version in the UA is frozen since iOS 26). A missing
 * or newer version gets the latest (27) wording.
 */
function isBeforeSafari27(ua: string): boolean {
  const major = Number(/Version\/(\d+)/.exec(ua)?.[1]);
  return major > 0 && major < 27;
}

export function detectLocationPlatform(): LocationPlatform {
  if (typeof navigator === 'undefined') return 'generic';
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    // Modern iPadOS masquerades as macOS but exposes touch points
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    // Third-party iOS browsers (all WebKit) brand their UAs
    if (/CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'ios-browser';
    return isBeforeSafari27(ua) ? 'ios-safari-26' : 'ios-safari';
  }
  if (/^Apple/.test(navigator.vendor ?? '')) {
    return isBeforeSafari27(ua) ? 'macos-safari-26' : 'macos-safari';
  }
  return 'generic';
}

/**
 * Ordered settings paths to check when a permission failure cannot be
 * classified ('permission-ambiguous'): shown AFTER the "Retry first" advice.
 * iOS Safari lists both the per-site toggle (Page menu) and the OS-level
 * Location Services toggle — a code-1 cannot tell them apart.
 *
 * Returns message keys under `Map.location.steps`, one line each. The copy
 * names real OS/browser menus, so it lives in the catalogs: Japanese uses the
 * labels the Japanese UI shows. The map GPS toast has no room for a list and
 * uses `Map.gps.toast.permission-ambiguous.<platform>` instead.
 */
export function getPermissionRecoverySteps(platform: LocationPlatform) {
  switch (platform) {
    case 'ios-safari':
      return ['ios-safari.site', 'ios-safari.os'] as const;
    case 'ios-safari-26':
      return ['ios-safari-26.site', 'ios-safari-26.os'] as const;
    case 'ios-browser':
      // Ambiguous covers both a per-site denial (inside the browser app) and
      // the OS-level toggle — list both, in-browser first
      return ['ios-browser.site', 'ios-browser.os'] as const;
    case 'macos-safari':
      return ['macos-safari'] as const;
    case 'macos-safari-26':
      return ['macos-safari-26'] as const;
    default:
      return ['generic'] as const;
  }
}
