declare module '@deck.gl/layers' {
  export class LineLayer {
    constructor(props: unknown);
  }
  export type Layer = unknown;
}

declare module '@deck.gl/mapbox' {
  export class MapboxOverlay {
    constructor(props: unknown);
    setProps(props: unknown): void;
  }
}
