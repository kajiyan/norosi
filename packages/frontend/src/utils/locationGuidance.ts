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

export type LocationPlatform = 'ios-safari' | 'ios-browser' | 'macos-safari' | 'generic';

export function detectLocationPlatform(): LocationPlatform {
  if (typeof navigator === 'undefined') return 'generic';
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    // Modern iPadOS masquerades as macOS but exposes touch points
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    // Third-party iOS browsers (all WebKit) brand their UAs
    return /CriOS|FxiOS|EdgiOS|OPiOS/i.test(ua) ? 'ios-browser' : 'ios-safari';
  }
  if (/^Apple/.test(navigator.vendor ?? '')) return 'macos-safari';
  return 'generic';
}

/**
 * Ordered settings paths to check when a permission failure cannot be
 * classified ('permission-ambiguous'): shown AFTER the "Retry first" advice.
 * iOS Safari lists both the per-site toggle (iOS 26 wording: Page menu) and
 * the OS-level Location Services toggle — a code-1 cannot tell them apart.
 */
export function getPermissionRecoverySteps(platform: LocationPlatform): string[] {
  switch (platform) {
    case 'ios-safari':
      return [
        'Safari: Page menu > More > Website Settings > Location > Allow',
        'iPhone: Settings > Privacy & Security > Location Services > Safari Websites > While Using the App',
      ];
    case 'ios-browser':
      // Ambiguous covers both a per-site denial (inside the browser app) and
      // the OS-level toggle — list both, in-browser first
      return [
        "Browser: check this site's location permission in your browser settings.",
        'iPhone: Settings > Privacy & Security > Location Services > your browser app > While Using the App',
      ];
    case 'macos-safari':
      return ['Safari > Settings > Websites > Location > Allow'];
    default:
      return [
        'Browser: enable location for this site in the site settings next to the address bar.',
      ];
  }
}

/**
 * Compact single-sentence fallback for toasts (the map GPS button has no room
 * for a step list, but the compass-only flow from the original report must
 * still reach a concrete settings destination).
 */
export function getPermissionToastHint(platform: LocationPlatform): string {
  switch (platform) {
    case 'ios-safari':
      return 'If no prompt appears, enable Safari Websites in iPhone Location Services.';
    case 'ios-browser':
      return "If no prompt appears, check this site's permission in your browser and enable your browser in iPhone Location Services.";
    case 'macos-safari':
      return 'If no prompt appears, check Safari > Settings > Websites > Location.';
    default:
      return "If no prompt appears, enable location for this site in your browser's site settings.";
  }
}
