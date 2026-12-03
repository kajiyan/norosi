import type { Metadata } from 'next';
import { getLayoutPadding } from '@/constants/layout';
import { CircleButton } from '@/components/ui/CircleButton';
import { CloseIcon, NorosiLogo } from '@/components/ui/Icons';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description:
    'NOROSI Privacy Policy: how the production service handles location, wallet, blockchain, analytics, and related data.',
  robots: { index: true, follow: true },
};

// Static literal — the date this copy was approved. Update on material changes.
const LAST_UPDATED = 'July 21, 2026';

/** Shared styling for inline links: visible underline + visible keyboard focus. */
const LINK_CLASS =
  'underline underline-offset-2 rounded-sm hover:text-stone-800 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-500';

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className={LINK_CLASS} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** Section heading matching the InfoDialog visual language (20px/700, Stone 800). */
function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-2">
      <h2 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
        {children}
      </h2>
    </div>
  );
}

const BODY = 'text-sm font-medium leading-5 tracking-[0.005em] text-stone-600 break-words';

/**
 * /privacy — public Privacy Policy for the production NOROSI service.
 *
 * A normal, indexable document route (NOT a dialog: no role="dialog", no focus
 * trap, ordinary document scroll) rendered in the info-dialog visual language
 * (white 16px-radius card, Stone palette, Inter). Explicit page + card colors
 * fix the old white-on-white light-mode failure, and getLayoutPadding() keeps
 * content clear of the fixed 64px Header and 52px bottom Bar (Issue #156).
 */
export default function PrivacyPage() {
  return (
    <main style={getLayoutPadding()} className="min-h-screen bg-stone-100">
      <div className="px-[13px] py-6 sm:py-10">
        <article className="relative mx-auto w-full max-w-[640px] overflow-hidden rounded-2xl bg-white shadow-[0px_9px_7px_0px_rgba(0,0,0,0.1)]">
          {/* Deterministic route-level close control — a real link to the map
              (direct visits have no reliable history to go "back" to). */}
          <div className="absolute right-2 top-2 z-10">
            <CircleButton
              as="a"
              href="/"
              icon={<CloseIcon />}
              variant="white"
              size="sm"
              aria-label="Back to map"
              className="focus-visible:ring-2 focus-visible:ring-stone-500 focus-visible:ring-offset-2"
            />
          </div>

          {/* Logo header (no hero image by design) */}
          <div className="flex justify-center px-10 pb-2 pt-10">
            <NorosiLogo height={32} className="text-stone-800" />
          </div>

          <div className="flex flex-col gap-10 px-8 py-6">
            {/* Title + intro */}
            <section className="flex flex-col gap-2">
              <div className="py-2">
                <h1 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
                  Privacy Policy
                </h1>
              </div>
              <p className="text-xs font-medium leading-4 tracking-[0.005em] text-stone-400">
                Last updated: {LAST_UPDATED}
              </p>
              <p className={BODY}>
                This Privacy Policy describes the publicly available NOROSI service at norosi.xyz,
                an independent project operated by an individual. It explains what we collect, what
                becomes public and permanent, what stays off-chain, and the choices you have.
                Contact:{' '}
                <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
                  info@norosi.xyz
                </a>
                .
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Privacy at a glance</SectionHeading>
              <ul className={`${BODY} ml-5 list-disc space-y-2`}>
                <li>
                  If you mint, your wallet address, coordinates, message, and beacon connections
                  become public and permanent on the Polygon blockchain — they can&rsquo;t be
                  changed or removed.
                </li>
                <li>
                  If you light a temporary beacon, it is stored off-chain without your wallet
                  address and expires within 24 hours.
                </li>
                <li>
                  We access your device&rsquo;s location only after you grant browser permission,
                  and only to show the map, look up elevation and weather, and create a beacon.
                </li>
                <li>
                  We don&rsquo;t sell your personal data, and we don&rsquo;t send your precise
                  coordinates, wallet address, transaction hashes, token IDs, or any identifier that
                  points to a specific on-chain record to analytics.
                </li>
                <li>
                  Some data is handled by service providers (maps, wallet, blockchain, hosting,
                  analytics), and anything you publish to the blockchain is public.
                </li>
              </ul>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Blockchain data and permanence</SectionHeading>
              {/* Important callout — styled block, deliberately NOT a heading */}
              <div className="rounded-xl bg-stone-100 p-4">
                <p className={BODY}>
                  <strong className="text-stone-800">
                    Blockchain records are public and permanent.
                  </strong>{' '}
                  When an NFT is minted, the recipient wallet address used for the mint, the
                  coordinates encoded in the token ID, the message, and any beacon connection are
                  recorded permanently on Polygon, where anyone can read them. NOROSI&rsquo;s
                  contract has no delete or &ldquo;burn&rdquo; function, so we cannot change or
                  remove them — not even at your request. Only mint when you are comfortable making
                  that information public forever.
                </p>
              </div>
              <p className={BODY}>
                An NFT may later be transferred, so its current owner is not necessarily the person
                who minted it or the person who was present at the recorded location. Wallet
                addresses and token IDs are public pseudonymous identifiers — they do not
                necessarily identify a person on their own.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>What we collect and why</SectionHeading>
              <ul className={`${BODY} ml-5 list-disc space-y-2`}>
                <li>
                  <strong className="text-stone-800">Wallet information</strong> — the public
                  address of the wallet you connect. If you sign in, we also process a signed
                  sign-in message and a short-lived challenge to verify that you control the wallet.
                  If you mint, the address is recorded on the blockchain.
                </li>
                <li>
                  <strong className="text-stone-800">Device location</strong> — accessed through
                  your browser only after you grant permission; used to place you on the map, look
                  up elevation and weather, and create a beacon. Coordinates contained in a NOROSI
                  URL come from the URL itself — they are not a reading of your device&rsquo;s
                  location.
                </li>
                <li>
                  <strong className="text-stone-800">Message</strong> — the text you add to a
                  beacon.
                </li>
                <li>
                  <strong className="text-stone-800">Beacon connections</strong> — if you create a
                  beacon in response to another beacon, we record the connection so NOROSI can
                  display the network. For a minted beacon the connection is public and permanent on
                  Polygon; for a temporary beacon it expires with the beacon.
                </li>
                <li>
                  <strong className="text-stone-800">IP address and request information</strong> —
                  NOROSI&rsquo;s infrastructure receives this when you use the service. We use it to
                  deliver and secure NOROSI, prevent abuse, and limit request rates. It may also
                  appear in operational logs for the periods described below. We don&rsquo;t store
                  your IP address with a beacon, and we don&rsquo;t explicitly include your precise
                  latitude or longitude in our server application log messages.
                </li>
              </ul>
              <p className={BODY}>
                We process this information to provide the service you request and to keep it safe
                and reliable.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Temporary beacons</SectionHeading>
              <p className={BODY}>
                A temporary beacon can be created with or without a connected wallet. We store its
                coordinates, message, and any connection you create to another beacon off-chain so
                the beacon can appear on the map. It expires within 24 hours and stops appearing;
                the expired database record is normally removed automatically within a few days. No
                wallet address is stored in the temporary beacon record.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Service providers</SectionHeading>
              <p className={BODY}>
                To run NOROSI, some data is handled by others. For elevation and weather, our
                servers — not your browser — contact{' '}
                <ExternalLink href="https://open-meteo.com/en/terms">Open-Meteo</ExternalLink> and
                the{' '}
                <ExternalLink href="https://maps.gsi.go.jp/development/elevation_s.html">
                  Geospatial Information Authority of Japan (GSI)
                </ExternalLink>
                , so your IP address isn&rsquo;t exposed to them; we send only the coordinates
                needed for the lookup, and Open-Meteo states its logs are deleted after 90 days. Our
                hosting provider (Amazon Web Services) processes requests, keeps operational logs,
                and stores temporary beacons; Upstash stores rate-limit records, single-use sign-in
                codes, and the elevation lookup cache.
              </p>
              <p className={BODY}>
                Your browser also connects to some providers directly: map tiles (OpenFreeMap, CARTO
                — which see the area of the map you view), your wallet provider and
                wallet-connection services, Polygon RPC services, and blockchain indexing services,
                which receive the geographic area and public identifiers needed for each query. If
                you choose &ldquo;View on OpenSea,&rdquo; OpenSea receives the public contract and
                token identifiers contained in the link. Where your browser connects to a provider
                directly, that provider may also receive your IP address and standard request
                information, such as browser details and the referring page. When you contact us by
                email, our email provider processes your message and address under its own policy.
              </p>
              <p className={BODY}>
                We don&rsquo;t sell your personal data. Some of our service providers (such as
                Google and Amazon Web Services) may process data outside your country of residence.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Cookies and analytics</SectionHeading>
              <p className={BODY}>
                NOROSI uses a cookie to keep you signed in; it lasts about an hour and is sent only
                to NOROSI. We use Google Analytics to understand how the public service is used,
                monitor reliability, and improve the product. Usage data is collected automatically
                from the first page you open — the general page category you viewed, a sanitized
                page title, the referring website&rsquo;s domain, product interactions, session and
                engagement information, browser and device details, an approximate location derived
                from your IP address, and a pseudonymous browser identifier. Google states that it
                uses IP addresses to determine approximate location and discards the raw IP address
                before the data is logged.
              </p>
              <p className={BODY}>
                <strong className="text-stone-800">
                  We do not send your precise coordinates, wallet address, transaction hashes, token
                  IDs, or any identifier that points to a specific on-chain record to analytics.
                </strong>{' '}
                Wallet addresses and on-chain identifiers are public, but combining them with
                browser and session information would create new links between your analytics
                activity and public blockchain activity — so we exclude them. We do not use
                analytics for advertising, and this property has no Google Ads links.
              </p>
              <p className={BODY}>
                Google Analytics may set cookies such as <code>_ga</code>. You can block or delete
                analytics cookies through your browser settings; blocking analytics cookies alone
                should not affect wallet sign-in, but blocking all cookies may prevent it, because
                the sign-in cookie above is essential. Blocking cookies may not by itself prevent
                every request to Google Analytics; to prevent your site activity from being made
                available to Google Analytics, you can use the{' '}
                <ExternalLink href="https://tools.google.com/dlpage/gaoptout">
                  Google Analytics Opt-out Browser Add-on
                </ExternalLink>
                .
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Information stored in your browser</SectionHeading>
              <p className={BODY}>
                Besides the sign-in cookie, NOROSI keeps some information in your browser so the app
                works: your wallet-connection preference and the wallet address you signed in with
                (not the sign-in credential itself), a local copy of public on-chain beacon data for
                faster loading, and short-lived interface state. You can clear all of this in your
                browser settings.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>How long we keep data</SectionHeading>
              <dl className={`${BODY} space-y-2`}>
                <div>
                  <dt className="font-bold text-stone-800">On-chain data</dt>
                  <dd>
                    Wallet address, coordinates, message, and beacon connections — permanent; cannot
                    be deleted.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">Temporary beacons</dt>
                  <dd>
                    Stop appearing within 24 hours; the expired record is normally removed within a
                    few days.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">Sign-in session</dt>
                  <dd>
                    About an hour. Short-lived security records used for sign-in and rate limiting
                    expire with their windows, generally within five minutes to one hour.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">Lookup caches</dt>
                  <dd>
                    Elevation results are cached by a small map cell of roughly 25 meters — not your
                    exact coordinates — for up to about a month; weather for up to about 30 minutes.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">In your browser</dt>
                  <dd>
                    The public beacon cache is normally removed once it is about seven days old, the
                    next time NOROSI&rsquo;s browser-side cleanup runs; it may remain longer if you
                    don&rsquo;t reopen the service. Interface state lasts for the tab session;
                    wallet preferences remain until you change them or clear your browser.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">Analytics</dt>
                  <dd>
                    Google Analytics retains user-level and event-level data for 14 months, and
                    analytics cookies may remain for up to about two years, unless you delete them
                    sooner.
                  </dd>
                </div>
                <div>
                  <dt className="font-bold text-stone-800">Server logs</dt>
                  <dd>
                    Our server application logs are kept for about one month. We do not enable
                    content-delivery or security access logging for the public NOROSI service.
                  </dd>
                </div>
              </dl>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Camera and motion</SectionHeading>
              <p className={BODY}>
                The AR view asks your browser for camera and device-motion access to place beacons
                in the world around you. The camera feed and motion data are used on your device and
                are not sent to NOROSI or any third party. You can decline or turn these off in your
                settings.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Your choices and rights</SectionHeading>
              <p className={BODY}>
                You control whether to share your device location, and you can revoke that
                permission at any time in your browser or device settings. Before you submit, NOROSI
                tells you whether the beacon will be permanent on-chain or temporary off-chain, and
                you can cancel instead of submitting. Depending on where you live and subject to
                applicable law, you may have rights to request access to, correction of, deletion
                of, or restriction of certain off-chain personal data, and you may also be able to
                lodge a complaint with your local data-protection authority. On-chain data is the
                exception: because it is permanent and has no delete function, we cannot change or
                erase it, even at your request. To make a request, contact us below; we respond
                within the time required by applicable law.
              </p>
            </section>

            <section className="flex flex-col gap-2">
              <SectionHeading>Contact us</SectionHeading>
              <p className={BODY}>
                NOROSI is an independent project operated by an individual. For privacy questions,
                data requests, technical questions, or bug reports, email{' '}
                <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
                  info@norosi.xyz
                </a>
                .
              </p>
            </section>
          </div>
        </article>
      </div>
    </main>
  );
}
