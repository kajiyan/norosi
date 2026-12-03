import { BODY, DateLine, ExternalLink, LINK_CLASS, SectionHeading } from './shared';

// Static literal — the date this copy was approved. Update on material changes.
const LAST_UPDATED = 'October 14, 2026';

/**
 * English Privacy Policy. Keep it in step with PrivacyContent.ja.tsx.
 *
 * SWC drops the leading space of JSX text that follows an element when that text holds an
 * HTML entity: `<code>x</code> isn&rsquo;t` renders "xisn’t". The two "</strong>— " below
 * predate this file and stay as published; new text that needs that space avoids entities.
 */
export function PrivacyContentEn() {
  return (
    <>
      {/* Title + intro */}
      <section className="flex flex-col gap-2">
        <div className="py-2">
          <h1 className="text-[20px] font-bold leading-none tracking-[0.005em] text-stone-800">
            Privacy Policy
          </h1>
        </div>
        <DateLine>Last updated: {LAST_UPDATED}</DateLine>
        <p className={BODY}>
          This Privacy Policy describes the publicly available NOROSI service at norosi.xyz, an
          independent project operated by an individual. It explains what we collect, what becomes
          public and permanent, what stays off-chain, and the choices you have. Contact:{' '}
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
            If you mint, your wallet address, coordinates, message, and beacon connections become
            public and permanent on the Polygon blockchain — they can&rsquo;t be changed or removed.
          </li>
          <li>
            If you light a temporary beacon, it is stored off-chain without your wallet address and
            stops appearing within 24 hours.
          </li>
          <li>
            We access your device&rsquo;s location only after you grant browser permission, and only
            to show the map, look up elevation and weather, and create a beacon.
          </li>
          <li>
            We don&rsquo;t sell your personal data, and we don&rsquo;t send your precise
            coordinates, wallet address, transaction hashes, token IDs, or any identifier that
            points to a specific on-chain record to analytics.
          </li>
          <li>
            Some data is handled by service providers, including providers outside Japan (maps,
            wallet, blockchain, hosting, analytics); what your browser sends to them directly is
            listed under{' '}
            <a href="#browser-transmissions" className={LINK_CLASS}>
              &ldquo;Information your browser sends to third parties&rdquo;
            </a>
            .
          </li>
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Blockchain data and permanence</SectionHeading>
        {/* Important callout — styled block, deliberately NOT a heading */}
        <div className="rounded-xl bg-stone-100 p-4">
          <p className={BODY}>
            <strong className="text-stone-800">Blockchain records are public and permanent.</strong>{' '}
            When an NFT is minted, the recipient wallet address used for the mint, the coordinates
            encoded in the token ID, the message, and any beacon connection are recorded permanently
            on Polygon, where anyone can read them. NOROSI&rsquo;s contract has no delete or
            &ldquo;burn&rdquo; function, so we cannot change or remove them — not even at your
            request. Only mint when you are comfortable making that information public forever.
          </p>
        </div>
        <p className={BODY}>
          An NFT may later be transferred, so its current owner is not necessarily the person who
          minted it or the person who was present at the recorded location. Wallet addresses and
          token IDs are public pseudonymous identifiers — they do not necessarily identify a person
          on their own.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>What we collect and why</SectionHeading>
        <ul className={`${BODY} ml-5 list-disc space-y-2`}>
          <li>
            <strong className="text-stone-800">Wallet information</strong> — the public address of
            the wallet you connect. If you sign in, we also process a signed sign-in message and a
            short-lived challenge to verify that you control the wallet. If you mint, the address is
            recorded on the blockchain.
          </li>
          <li>
            <strong className="text-stone-800">Device location</strong> — accessed through your
            browser only after you grant permission; used to place you on the map, look up elevation
            and weather, and create a beacon. Coordinates contained in a NOROSI URL come from the
            URL itself — they are not a reading of your device&rsquo;s location.
          </li>
          <li>
            <strong className="text-stone-800">Message</strong> — the text you add to a beacon.
          </li>
          <li>
            <strong className="text-stone-800">Beacon connections</strong> — if you create a beacon
            in response to another beacon, we record the connection so NOROSI can display the
            network. For a minted beacon the connection is public and permanent on Polygon; for a
            temporary beacon it is stored as part of the beacon’s record and is deleted with it.
          </li>
          <li>
            <strong className="text-stone-800">IP address and request information</strong> —
            NOROSI&rsquo;s infrastructure receives this when you use the service. We use it to
            deliver and secure NOROSI, prevent abuse, and limit request rates. It may also appear in
            operational logs for the periods described below. We don&rsquo;t store your IP address
            with a beacon, and we don&rsquo;t explicitly include your precise latitude or longitude
            in our server application log messages.
          </li>
        </ul>
        <p className={BODY}>
          We process this information to provide the service you request and to keep it safe and
          reliable.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Temporary beacons</SectionHeading>
        <p className={BODY}>
          A temporary beacon can be created with or without a connected wallet. We store its
          coordinates, message, and any connection you create to another beacon off-chain so the
          beacon can appear on the map. No wallet address is stored in the temporary beacon record.
          A temporary beacon stops appearing within 24 hours. For when its record is deleted, see
          “How long we keep data.”
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Service providers</SectionHeading>
        <p className={BODY}>
          To run NOROSI, some data is handled by others. This section covers what our servers send
          to providers and what is stored in services we use; what your browser sends to providers
          directly is listed in the next section.
        </p>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">
              Amazon Web Services (Amazon Web Services Japan G.K., Japan)
            </dt>
            <dd>
              Our hosting provider. It processes requests, keeps operational logs, and stores
              temporary beacons in its Tokyo region (Japan). Content delivery may pass through edge
              locations around the world that are close to you.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Upstash (Upstash, Inc., United States)</dt>
            <dd>
              Temporarily stores request counts to prevent abuse. IP addresses and wallet addresses
              are converted into hash values using a secret key, and the counts are kept for each
              value. It also stores single-use sign-in codes and the elevation lookup cache. The
              database is in the Tokyo region (Japan). Upstash publishes the terms for handling this
              data in its{' '}
              <ExternalLink href="https://upstash.com/trust/dpa.pdf">
                data processing agreement
              </ExternalLink>
              .
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              <ExternalLink href="https://open-meteo.com/en/terms">Open-Meteo</ExternalLink>{' '}
              (OpenMeteo GmbH, Switzerland) and the{' '}
              <ExternalLink href="https://maps.gsi.go.jp/development/elevation_s.html">
                Geospatial Information Authority of Japan (GSI)
              </ExternalLink>
            </dt>
            <dd>
              For elevation and weather, our servers — not your browser — contact them, so your IP
              address isn&rsquo;t exposed to them; we send only the coordinates needed for the
              lookup, and Open-Meteo states its logs are deleted after 90 days.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">
              Alchemy (Alchemy Insights, Inc., United States)
            </dt>
            <dd>
              Our servers use it to read public blockchain data, for example when issuing a mint
              signature. These queries include wallet addresses and token IDs. We do not send your
              IP address with these server-side queries.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">SAKURA internet Inc. (Japan)</dt>
            <dd>
              Email to info@norosi.xyz is received and stored on SAKURA internet&rsquo;s mail
              servers. We use your message and email address to respond to your inquiry.
            </dd>
          </div>
        </dl>
        <p className={BODY}>
          Data may be processed outside Japan. For the personal-information protection systems of
          the countries where providers outside Japan are located, see the Personal Information
          Protection Commission of Japan&rsquo;s{' '}
          <ExternalLink href="https://www.ppc.go.jp/enforcement/infoprovision/laws/">
            overview of foreign laws
          </ExternalLink>{' '}
          (in Japanese).
        </p>
      </section>

      <section id="browser-transmissions" className="flex flex-col gap-2">
        <SectionHeading>Information your browser sends to third parties</SectionHeading>
        <p className={BODY}>
          When you view or use NOROSI pages, your browser sends information to the providers below.
          With every such request, the provider receives your IP address and standard request
          information, such as your browser type; the only referrer it sees is NOROSI&rsquo;s domain
          (norosi.xyz). Each provider handles the information under its own privacy policy.
        </p>
        <dl className={`${BODY} space-y-3`}>
          <div>
            <dt className="font-bold text-stone-800">
              Google Analytics (including Google Tag Manager)
            </dt>
            <dd>Recipient: Google LLC (United States)</dd>
            <dd>
              When: on every NOROSI page, from the moment it opens. Google Tag Manager loads in
              every region; Google Analytics does not measure visits from the EU, the EEA, or the UK
            </dd>
            <dd>
              What: when Google Tag Manager loads, your IP address, browser and other request
              information, and NOROSI&rsquo;s domain as the referrer. For Google Analytics
              measurement, usage data such as the type of page you viewed, interactions within
              NOROSI, browser and device details, an approximate location derived from your IP
              address, and a browser identifier stored in a cookie (never coordinates, wallet
              addresses, or token IDs; for details, see{' '}
              <a href="#cookies-analytics" className={LINK_CLASS}>
                &ldquo;Cookies and analytics&rdquo;
              </a>
              )
            </dd>
            <dd>
              Our purpose: for Google Tag Manager, delivering the measurement tags and controlling
              when they run; for Google Analytics, understanding usage, monitoring reliability,
              improving the product, and research (as statistics that do not identify anyone)
            </dd>
            <dd>
              Recipient&rsquo;s purpose: providing analytics to NOROSI and maintaining that service.
              All data-sharing settings with Google are turned off (
              <ExternalLink href="https://policies.google.com/technologies/partner-sites">
                How Google uses information from sites that use its services
              </ExternalLink>
              )
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">OpenFreeMap (maps)</dt>
            <dd>Recipient: Hyperknot Software Kft. (Hungary)</dd>
            <dd>When: when a map is shown, including the map on the AR screen</dd>
            <dd>What: the numbers of the map tiles that cover the area you are viewing</dd>
            <dd>Our purpose: showing the map</dd>
            <dd>
              Recipient&rsquo;s purpose: delivering the map, maintaining and improving the service,
              and security and abuse prevention (
              <ExternalLink href="https://openfreemap.org/privacy/">privacy policy</ExternalLink>)
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">CARTO (map images)</dt>
            <dd>Recipient: CartoDB Inc. (United States)</dd>
            <dd>When: when you view an NFT&rsquo;s details or a collection, and when you mint</dd>
            <dd>
              What: the numbers of the map tiles for the map image. The mint animation fetches a map
              image of the area around where you lit the beacon
            </dd>
            <dd>Our purpose: showing map images</dd>
            <dd>
              Recipient&rsquo;s purpose: delivering and protecting the maps (abuse prevention, rate
              limiting). CARTO states that it may use aggregated, de-identified information for its
              own business (
              <ExternalLink href="https://carto.com/privacy">privacy policy</ExternalLink>)
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">The Graph (blockchain data queries)</dt>
            <dd>
              Recipient: the gateway run by The Graph Foundation (Cayman Islands), and the
              independent indexers that receive queries from it (operators in The Graph&rsquo;s
              network, located in various countries)
            </dd>
            <dd>
              When: when you view the map, the AR screen, a collection, an NFT&rsquo;s details, or
              connections
            </dd>
            <dd>
              What: the content of each query, which includes the IDs of the map cells covering the
              area you are viewing or the area around your current location (the finest are hexagons
              about 9 meters on a side), token IDs, tree numbers, and, when you view a collection,
              the wallet address
            </dd>
            <dd>Our purpose: loading beacon data from the blockchain</dd>
            <dd>
              Recipient&rsquo;s purpose: processing queries, managing and improving the service, and
              security and abuse prevention. The Graph&rsquo;s privacy policy states that query
              content is disclosed to indexers, and that indexers may disclose this information to
              anyone at any time (
              <ExternalLink href="https://thegraph.com/privacy/">privacy policy</ExternalLink>)
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Alchemy (blockchain access)</dt>
            <dd>Recipient: Alchemy Insights, Inc. (United States)</dd>
            <dd>When: for example, while your wallet is connected and when you mint</dd>
            <dd>
              What: requests to read the blockchain (such as token IDs and wallet addresses). Before
              a mint, to check that it will succeed and to estimate the fee (gas), we also send the
              mint&rsquo;s contents — the receiving wallet address, coordinates, message,
              connection, and signature. This check happens before you approve in your wallet, so it
              is sent even if you then cancel the mint
            </dd>
            <dd>Our purpose: reading blockchain state and checking a mint in advance</dd>
            <dd>
              Recipient&rsquo;s purpose: providing, operating, and improving the quality of its
              services, maintaining security, and preventing abuse. Alchemy states that it may also
              use aggregated, de-identified information for other lawful purposes (
              <ExternalLink href="https://legal.alchemy.com/">
                terms of service and data processing agreement
              </ExternalLink>
              )
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">WalletConnect (wallet connection)</dt>
            <dd>Recipient: Reown, Inc. (United States)</dd>
            <dd>
              When: when you connect MetaMask on your phone by scanning a QR code from a computer
              that does not have the MetaMask extension
            </dd>
            <dd>
              What: encrypted connection messages (designed so the recipient cannot read their
              content) and browser and software details
            </dd>
            <dd>Our purpose: connecting your wallet</dd>
            <dd>
              Recipient&rsquo;s purpose: providing the service. Reown&rsquo;s privacy policy also
              lists usage analytics, research and development, marketing, and abuse prevention (
              <ExternalLink href="https://reown.com/privacy-policy">privacy policy</ExternalLink>)
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">MetaMask (wallet connection)</dt>
            <dd>Recipient: Consensys Software Inc. (United States)</dd>
            <dd>
              When: when you connect MetaMask from a browser on your phone (not when you use the
              browser inside the MetaMask app or the extension on a computer)
            </dd>
            <dd>
              What: NOROSI&rsquo;s name and URL, a connection channel ID, and encrypted connection
              messages
            </dd>
            <dd>Our purpose: connecting your wallet</dd>
            <dd>
              Recipient&rsquo;s purpose: relaying the connection, providing the service&rsquo;s
              basic functions, and preventing attacks and abuse (
              <ExternalLink href="https://metamask.io/privacy-notice">privacy notice</ExternalLink>)
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Base Account (Coinbase)</dt>
            <dd>Recipient: Coinbase Bermuda Technologies Limited (Bermuda)</dd>
            <dd>When: when you choose Base Account on the connection screen</dd>
            <dd>
              What: NOROSI&rsquo;s name and icon, the network to connect to, and the content of
              connection and signature requests. Choosing Base Account opens a Coinbase window, and
              what happens there is governed by Coinbase&rsquo;s privacy policy
            </dd>
            <dd>Our purpose: connecting and signing with Base Account</dd>
            <dd>
              Recipient&rsquo;s purpose: providing Coinbase Wallet Account (formerly Base Account) (
              <ExternalLink href="https://wallet.coinbase.com/privacy-policy">
                privacy policy
              </ExternalLink>
              )
            </dd>
          </div>
        </dl>
        <p className={BODY}>
          If you choose &ldquo;View on OpenSea,&rdquo; you go to OpenSea&rsquo;s page, and OpenSea
          receives the public contract and token identifiers contained in the link.
        </p>
      </section>

      <section id="cookies-analytics" className="flex flex-col gap-2">
        <SectionHeading>Cookies and analytics</SectionHeading>
        <p className={BODY}>
          NOROSI uses a cookie to keep you signed in; it lasts about an hour and is sent only to
          NOROSI. If you choose a language with the language switcher, NOROSI also sets a cookie
          that remembers that choice (Japanese or English); it lasts one year and is used only to
          decide which language to show. Without that cookie, NOROSI reads your browser&rsquo;s
          language setting to choose between Japanese and English; this setting is not stored.
        </p>
        <p className={BODY}>
          We use Google Analytics to understand how the public service is used, monitor reliability,
          and improve the product. Usage data is collected automatically from the first page you
          open — the general page category you viewed, a sanitized page title, the referring
          website&rsquo;s domain, product interactions, session and engagement information, browser
          and device details, an approximate location derived from your IP address, and a
          pseudonymous browser identifier. Google states that it uses IP addresses to determine
          approximate location and discards the raw IP address before the data is logged. We do not
          run Google Analytics for visits from the European Union (EU), the European Economic Area
          (EEA), or the United Kingdom: nothing is measured and no analytics cookies are set. Google
          determines where a visit comes from by its IP address.
        </p>
        <p className={BODY}>
          All of our Google Analytics data-sharing settings are turned off. In that case, Google
          states that it uses NOROSI&rsquo;s analytics data to provide and maintain the Analytics
          service. We also don&rsquo;t use Google signals, which links analytics data with
          information about people signed in to their Google accounts.
        </p>
        <p className={BODY}>
          We may also use analytics results for research and academic presentations (such as papers
          and conference talks), after aggregating them into statistics that do not identify anyone.
          Only these aggregated statistics are published or shared with people involved in the
          research; we never publish or share information that identifies a person or links to a
          specific on-chain record. If we want to use records that identify a person for research,
          we will ask for that person’s consent first.
        </p>
        <p className={BODY}>
          <strong className="text-stone-800">
            We do not send your precise coordinates, wallet address, transaction hashes, token IDs,
            or any identifier that points to a specific on-chain record to analytics.
          </strong>{' '}
          Wallet addresses and on-chain identifiers are public, but combining them with browser and
          session information would create new links between your analytics activity and public
          blockchain activity — so we exclude them. We do not use analytics for advertising, and
          this property has no Google Ads links.
        </p>
        <p className={BODY}>
          Google Analytics may set cookies such as <code>_ga</code>. You can block or delete
          analytics cookies through your browser settings; blocking analytics cookies alone should
          not affect wallet sign-in, but blocking all cookies may prevent it, because the sign-in
          cookie above is essential. Blocking cookies may not by itself prevent every request to
          Google Analytics; to prevent your site activity from being made available to Google
          Analytics, you can use the{' '}
          <ExternalLink href="https://tools.google.com/dlpage/gaoptout">
            Google Analytics Opt-out Browser Add-on
          </ExternalLink>
          .
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Information stored in your browser</SectionHeading>
        <p className={BODY}>
          Besides the sign-in cookie, NOROSI keeps the following in your browser so the app works:
        </p>
        <ul className={`${BODY} ml-5 list-disc space-y-2`}>
          <li>
            Your wallet-connection preference and the wallet address you signed in with: to keep
            your wallet connected (not the sign-in credential itself)
          </li>
          <li>A copy of public on-chain beacon data: to load faster</li>
          <li>Short-lived interface state: to keep the screen you are using</li>
          <li>
            A record that the Information dialog has been shown once and, right after you switch
            languages, that it should reopen: to decide whether to open the dialog automatically. It
            contains no personal data
          </li>
        </ul>
        <p className={BODY}>
          How long these are kept is described in “How long we keep data.” You can clear all of this
          in your browser settings.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>How long we keep data</SectionHeading>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">On-chain data</dt>
            <dd>
              Wallet address, coordinates, message, and beacon connections — permanent; cannot be
              deleted.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Temporary beacons</dt>
            <dd>
              Stop appearing within 24 hours; the expired record is normally removed within a few
              days.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Sign-in session</dt>
            <dd>
              About an hour. Short-lived security records used for sign-in and rate limiting
              (Upstash) expire within roughly five minutes to one hour.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Lookup caches</dt>
            <dd>
              Elevation results are cached by a small map cell of roughly 25 meters — not your exact
              coordinates — for up to about a month; weather for up to about 30 minutes.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">In your browser</dt>
            <dd>
              The copy of public beacon data is normally removed once it is about seven days old, by
              a cleanup that runs periodically while you use NOROSI; it may remain longer if you
              don&rsquo;t open NOROSI. Interface state lasts until you close the tab; wallet
              preferences remain until you change them or clear your browser data.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Analytics</dt>
            <dd>
              Google Analytics is set to keep user-level and event-level data for 14 months. The
              period for user-level data restarts each time the same browser is active again, and
              expired data is deleted automatically each month. This setting does not apply to
              aggregated standard reports, which are not linked to individuals. Analytics cookies
              may remain for up to about two years, unless you delete them sooner.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Research statistics</dt>
            <dd>
              Aggregated statistics used for research, which do not identify anyone, are kept for
              ten years after the paper is published.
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
          The AR view asks your browser for camera and device-motion access to place beacons in the
          world around you. The camera feed and motion data are used on your device and are not sent
          to NOROSI or any third party. You can decline or turn these off in your settings.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Your choices and rights</SectionHeading>
        <p className={BODY}>
          You control whether to share your device location, and you can revoke that permission at
          any time in your browser or device settings. Before you submit, NOROSI tells you whether
          the beacon will be permanent on-chain or temporary off-chain. You can cancel before the
          beacon is finalized; for a permanent beacon, however, the check that runs before you
          approve in your wallet sends the mint&rsquo;s contents to Alchemy (see{' '}
          <a href="#browser-transmissions" className={LINK_CLASS}>
            &ldquo;Information your browser sends to third parties&rdquo;
          </a>
          ).
        </p>
        <p className={BODY}>
          For personal data we hold about you, you can ask us to tell you the purposes of use, to
          disclose it (including records of providing it to third parties), to correct, add to, or
          delete it, to stop using or erase it, and to stop providing it to third parties. Depending
          on where you live and subject to applicable law, you may have other rights as well, and
          you may be able to lodge a complaint with your local data-protection authority. We respond
          within the time required by applicable law.
        </p>
        <p className={BODY}>
          We cannot change or delete the records on the blockchain themselves. When we receive a
          request, we will consider, in accordance with applicable law, how to handle the
          information under our control, and let you know the outcome.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>How to make a request</SectionHeading>
        <dl className={`${BODY} space-y-2`}>
          <div>
            <dt className="font-bold text-stone-800">How to request</dt>
            <dd>
              Email{' '}
              <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
                info@norosi.xyz
              </a>{' '}
              with what you are asking for and the information it concerns (for example, a wallet
              address, or when and where you lit a beacon).
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Identity check</dt>
            <dd>
              To confirm that the request comes from you, we ask you to continue by email. For
              information tied to a wallet, we may ask you to sign a message with that wallet. If
              someone makes a request on your behalf, we may ask for documents that show their
              authority.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">How we respond</dt>
            <dd>By email, as a rule.</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Fees</dt>
            <dd>There is no fee.</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Operator’s name and address</dt>
            <dd>We will tell you without delay if you ask.</dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Complaints</dt>
            <dd>
              Complaints and questions about how we handle personal information are also accepted at
              the email address above.
            </dd>
          </div>
          <div>
            <dt className="font-bold text-stone-800">Security measures</dt>
            <dd>
              Connections to NOROSI are encrypted with HTTPS. Only the operator can use
              NOROSI&rsquo;s administrator accounts (the cloud services&rsquo; consoles and keys),
              and we aim to limit access to what each task needs. We collect and keep only what we
              need — for example, temporary beacon records store no wallet address or IP address —
              and delete data as described in “How long we keep data.” We use the external services
              that run NOROSI (Amazon Web Services, Upstash, Google, SAKURA internet, and Alchemy)
              after reviewing each provider&rsquo;s published terms, and we checked the contracting
              party and its country (Japan and the United States). For Amazon Web Services and
              Upstash, we also confirmed that the data is stored in the Tokyo region (Japan). For
              providers outside Japan, we understand the personal-information protection system of
              the United States, where they are located, from the Personal Information Protection
              Commission&rsquo;s published information (understanding the external environment).
            </dd>
          </div>
        </dl>
      </section>

      {/* The Japanese version prevails (operator's decision, 2026-10-12). This section is
          the only place that says so; change it here and in PrivacyContent.ja.tsx. */}
      <section className="flex flex-col gap-2">
        <SectionHeading>Language versions</SectionHeading>
        <p className={BODY}>
          This Privacy Policy is available in Japanese and English. If the Japanese and English
          versions differ, the Japanese version prevails.
        </p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionHeading>Contact us</SectionHeading>
        <p className={BODY}>
          For privacy questions, data requests, technical questions, or bug reports, email{' '}
          <a href="mailto:info@norosi.xyz" className={LINK_CLASS}>
            info@norosi.xyz
          </a>
          .
        </p>
      </section>
    </>
  );
}
