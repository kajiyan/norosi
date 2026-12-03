const React = require('react');

const MockMap = React.forwardRef(function MockMap(props, ref) {
  const {
    children,
    onLoad,
    onError,
    onMove,
    onMoveEnd,
    onMoveStart,
    onClick,
    onMouseDown,
    mapStyle,
    initialViewState,
    dragRotate,
    attributionControl,
    ...restProps
  } = props;

  const mapRef = React.useRef({
    getMap: () => ({
      getBounds: () => ({
        getWest: () => 139.7,
        getSouth: () => 35.6,
        getEast: () => 139.8,
        getNorth: () => 35.7,
      }),
      getCenter: () => ({ lng: 139.75, lat: 35.65 }),
      getZoom: () => 12,
      addControl: jest.fn(),
      removeControl: jest.fn(),
    }),
    flyTo: jest.fn(),
  });

  React.useImperativeHandle(ref, () => mapRef.current);

  React.useEffect(() => {
    setTimeout(() => onLoad && onLoad(), 100);
  }, [onLoad]);

  const handleMoveStart = () => {
    const mockEvent = {
      viewState: { zoom: 12, latitude: 35.65, longitude: 139.75 },
    };
    onMove && onMove(mockEvent);
    setTimeout(() => onMoveEnd && onMoveEnd(mockEvent), 50);
  };

  return React.createElement(
    'div',
    Object.assign({}, restProps, {
      'data-testid': 'map-container',
      onClick: function (e) {
        if (onClick) onClick(e);
        handleMoveStart();
      },
    }),
    children,
  );
});

const MockMarker = function MockMarker(props) {
  const { children, onClick, ...restProps } = props;
  return React.createElement(
    'div',
    Object.assign({}, restProps, { 'data-testid': 'map-marker', onClick: onClick }),
    children,
  );
};

// Plain object — properties are writable so tests can temporarily
// swap `default` via jest.requireMock() for error simulation.
module.exports = {
  __esModule: true,
  default: MockMap,
  Marker: MockMarker,
  NavigationControl: function NavigationControl(props) {
    return React.createElement('div', { 'data-testid': 'nav-control-' + props.position });
  },
  AttributionControl: function AttributionControl(props) {
    return React.createElement('div', { 'data-testid': 'attribution-' + props.position });
  },
  // GeoJSON source: expose `data` so tests can assert the geometry.
  Source: function Source(props) {
    return React.createElement(
      'div',
      { 'data-testid': 'map-source-' + props.id, 'data-geojson': JSON.stringify(props.data) },
      props.children,
    );
  },
  Layer: function Layer(props) {
    return React.createElement('div', { 'data-testid': 'map-layer-' + props.id });
  },
  useControl: jest.fn(),
  // No live map in jsdom: map-bound overlays (SightLine HUD) render nothing.
  useMap: () => ({ current: undefined }),
};
