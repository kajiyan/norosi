/** Tests for the page-level basemap attribution: separate readable OSM + CARTO links. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import MapAttribution from '../MapAttribution';

it('renders separate OpenStreetMap and CARTO links with the expected hrefs', () => {
  render(<MapAttribution />);

  const osm = screen.getByRole('link', { name: /openstreetmap/i });
  const carto = screen.getByRole('link', { name: /carto/i });

  expect(osm).toHaveAttribute('href', 'https://www.openstreetmap.org/copyright');
  expect(carto).toHaveAttribute('href', 'https://carto.com/attribution/');
  // Distinct anchors, opened safely.
  expect(osm).not.toBe(carto);
  for (const a of [osm, carto]) {
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', expect.stringContaining('noopener'));
  }
});

it('is a single element (rendered once per page by callers, not per card)', () => {
  const { container } = render(<MapAttribution className="custom" />);
  expect(container.querySelectorAll('a')).toHaveLength(2);
  expect(container.firstChild).toHaveClass('custom');
});
