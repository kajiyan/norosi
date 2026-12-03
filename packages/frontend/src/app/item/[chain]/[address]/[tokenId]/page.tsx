import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ItemDetailPage } from '@/components/features/ItemDetail';
import { resolveActiveItemNftReference } from '@/lib/chain/activeNftReference';
import { OG_RENDER_VERSION } from '@/lib/og/version';

interface PageProps {
  params: Promise<{
    chain: string;
    address: string;
    tokenId: string;
  }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { chain, address, tokenId } = await params;
  // Same active-deployment gate as the page body: token data is looked up by
  // tokenId alone, so without this a crafted chain/address URL would still get
  // a genuine-looking NOROSI title + OG image in link previews even though the
  // page itself 404s. (Deployment misconfiguration throws instead of 404ing —
  // see resolveActiveItemNftReference.)
  const nftReference = resolveActiveItemNftReference(chain, address, tokenId);
  if (!nftReference) {
    notFound();
  }

  // Version the public OG URL so browser/social/CDN caches refetch after a renderer
  // change instead of serving a stale (pre-#184) PNG from an immutable URL (#184).
  const ogImageUrl = `/api/og/${nftReference.tokenId}?v=${OG_RENDER_VERSION}`;
  return {
    title: `Token ${nftReference.tokenId}`,
    description: `NOROSI NFT ${nftReference.tokenId} — coordinates, elevation, generation, and network references on-chain.`,
    openGraph: {
      title: `NOROSI ${nftReference.tokenId}`,
      images: [{ url: ogImageUrl, width: 1200, height: 630 }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `NOROSI ${nftReference.tokenId}`,
      images: [ogImageUrl],
    },
  };
}

export default async function ItemPage({ params }: PageProps) {
  const { chain, address, tokenId } = await params;

  // Bind the route params to the ACTIVE deployment (canonical chain slug,
  // contract address, token id — replaces the old format-only isAddress /
  // numeric checks). Mismatches — foreign contracts, non-active chains,
  // non-canonical or structurally-invalid token ids — 404 here, so the client
  // tree only ever sees verified values.
  const nftReference = resolveActiveItemNftReference(chain, address, tokenId);
  if (!nftReference) {
    notFound();
  }

  return <ItemDetailPage nftReference={nftReference} />;
}
