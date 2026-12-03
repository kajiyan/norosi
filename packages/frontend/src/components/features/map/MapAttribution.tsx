import React, { memo } from 'react';

/**
 * Attribution for the CARTO Positron raster basemap used by the static maps.
 * Rendered ONCE per page (not inside each map / card link), with separate readable,
 * linkable credits for OpenStreetMap and CARTO per their attribution guidelines.
 */
const OSM_HREF = 'https://www.openstreetmap.org/copyright';
const CARTO_HREF = 'https://carto.com/attribution/';

interface MapAttributionProps {
  className?: string;
}

const MapAttribution: React.FC<MapAttributionProps> = memo(({ className = '' }) => (
  <p className={`text-[10px] leading-tight text-gray-400 ${className}`}>
    ©{' '}
    <a
      href={OSM_HREF}
      target="_blank"
      rel="noopener noreferrer"
      className="underline hover:text-gray-600"
    >
      OpenStreetMap
    </a>{' '}
    contributors ©{' '}
    <a
      href={CARTO_HREF}
      target="_blank"
      rel="noopener noreferrer"
      className="underline hover:text-gray-600"
    >
      CARTO
    </a>
  </p>
));

MapAttribution.displayName = 'MapAttribution';

export default MapAttribution;
