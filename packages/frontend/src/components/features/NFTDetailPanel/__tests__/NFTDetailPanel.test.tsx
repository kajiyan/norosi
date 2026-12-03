/**
 * The map note for a minted token: the note itself opens the item page (no separate
 * "eyes" button), and its footer shows the tree icon in place of the word. The link is
 * named explicitly, since Fusen's labelled region would otherwise replace the whole note
 * (tree position included) in the computed name.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import { NFTDetailPanel } from '../NFTDetailPanel';
import { createMockToken } from '@/test-utils/createMockToken';
import type { ProcessedToken } from '@/types/mapTypes';

jest.mock('@/lib/chain/tokenUrls', () => ({
  buildItemUrl: (tokenId: string) => `/item/amoy/0xabc/${tokenId}`,
}));

const token = {
  ...createMockToken({ tokenId: '42', treeId: '12', treeIndex: '0', message: 'あるよ！' }),
  numericLatitude: 35.6789,
  numericLongitude: 139.7671,
  numericElevation: 0,
  numericColorIndex: 0,
  numericGeneration: 1,
  numericTree: 12,
  numericTreeIndex: 0,
  createdAtTimestamp: 1_700_000_000,
  firstReferenceAt: null,
} satisfies ProcessedToken;

/** Render and wait for the fade-in: the dialog is `inert` until the first animation frame. */
async function renderVisible() {
  render(<NFTDetailPanel token={token} onClose={() => {}} />);
  await waitFor(() => expect(screen.getByRole('dialog')).not.toHaveAttribute('inert'));
}

it('opens the item page from the note itself, its only link (no lineage button)', async () => {
  await renderVisible();

  expect(screen.getAllByRole('link')).toHaveLength(1);
  const note = screen.getByRole('link', { name: 'View details: あるよ！ (Tree #12 - #0 / 999)' });
  expect(note).toHaveAttribute('href', expect.stringMatching(/\/item\/amoy\/0xabc\/42$/));
  // The note inside is decorative: the link's name already carries the message, so there is
  // no second labelled region (and no live region) for assistive tech to read.
  expect(within(note).queryByRole('region')).toBeNull();
  expect(note.querySelector('[aria-hidden="true"]')).not.toBeNull();
});

it('shows the tree icon instead of the word', async () => {
  await renderVisible();

  const footer = screen.getByText('#12 - #0 / 999');
  expect(footer.closest('span')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  expect(screen.queryByText(/Tree/)).not.toBeInTheDocument();
});

it('marks the note as a way to the detail page with the eyes after the page count', async () => {
  await renderVisible();

  const count = screen.getByText('4/54');
  expect(count.querySelector('span[aria-hidden="true"] svg')).not.toBeNull();
});
