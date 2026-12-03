declare module '@deck.gl/layers' {
  export class LineLayer {
    constructor(props: unknown);
  }
  export class PathLayer {
    constructor(props: unknown);
  }
  export type Layer = unknown;
}

declare module '@deck.gl/extensions' {
  export class PathStyleExtension {
    constructor(opts?: { dash?: boolean; highPrecisionDash?: boolean; offset?: boolean });
  }
}

declare module '@deck.gl/mapbox' {
  export class MapboxOverlay {
    constructor(props: unknown);
    setProps(props: unknown): void;
  }
}
