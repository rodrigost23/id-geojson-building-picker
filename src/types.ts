/** A longitude and latitude pair. */
export type Point = number[];

/** A closed or open list of points. */
export type Ring = Point[];

/** West, south, east, north. */
export type Bounds = number[];

export type Tags = Record<string, string>;

/** Properties of an ArcGIS footprint feature. */
export type Props = Record<string, any>;

/** A footprint from the city service, or one that exists only in the compose plan. */
export interface Candidate {
  key: string;
  props: Props;
  ring: Ring;
  bounds: Bounds;
  area: number;
  code: string;
  distance: number;
  virtual?: boolean;
  /** Holes of a merged body that stands in the plan only. */
  holes?: Ring[];
  /** The footprints a merged roof piece stands for. */
  mergedFrom?: Candidate[];
}

/** A footprint with a ring and an area, as geometry helpers need it. */
export interface Shape {
  ring: Ring;
  area?: number;
}

/** What a click on a footprint does with the buildings already in the edit. */
export interface Classification {
  kind: 'create' | 'update' | 'container' | 'conflict';
  outline?: any;
  ring?: Ring;
  inside?: any;
  relation?: any;
}

/** An iD or Rapid entity. The editors ship no type definitions, so entities stay loose. */
export type OsmEntity = any;

/** A member of a relation. */
export interface RelationMember {
  id: string;
  type: string;
  role: string;
}

/** What replaces the geometry of an existing way: a ring and the source properties, with optional tags to fill in. */
export interface ReplaceSource extends Shape {
  props: Props;
  fill?: Tags;
}

/** A building found in the edit: its outline way, the outline ring, and the relation when it is a multipolygon. */
export interface FoundBuilding {
  way: OsmEntity;
  ring: Ring;
  relation?: OsmEntity;
}

/** An iD action: a function from graph to graph, with optional metadata. */
export type OsmAction = any;

/**
 * The editor context as the script sees it. iD and Rapid differ, so the wrappers in
 * editor/context.ts hand out this one shape.
 */
export interface EditorContext {
  raw: any;
  lib: any;
  graph(): any;
  history(): { intersects(extent: any): OsmEntity[] };
  perform(...args: any[]): void;
  batch(run: () => void): void;
  select(ids: string[]): void;
  projection: any;
  project(loc: Point): Point;
  mapNode(): Element | null;
  showMenu?(point: Point, loc: Point, operations: any[]): void;
  closeMenu?(): void;
  changeset?: any;
}

/** Resolves vertices to existing or new nodes. */
export interface Snapper {
  resolve(loc: Point): string;
  nodeActions(): OsmAction[];
  insertActions(): OsmAction[];
}

/** The mouse and keyboard events the document listeners receive. */
export type InputEvent = MouseEvent | KeyboardEvent | PointerEvent;

/** An iD graph. Treated as opaque: the editors ship no type definitions. */
export type OsmGraph = any;
