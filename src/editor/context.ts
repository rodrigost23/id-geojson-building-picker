import type { EditorContext, Point } from '../types.js';
/**
 * The openstreetmap.org embed keeps the editor context in a closure, so it is
 * captured by wrapping the factory function on the global iD namespace.
 */
export function installContextHook() {
  function wrapNamespace(namespace: any) {
    if (!namespace || typeof namespace !== 'object') return namespace;
    return new Proxy(namespace, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop === 'coreContext' && typeof value === 'function') {
          return function (this: unknown, ...args: any[]) {
            const created = value.apply(this, args);
            window.__buildingPickerContext = created;
            return created;
          };
        }
        return value;
      },
    });
  }

  if (Object.getOwnPropertyDescriptor(window, 'iD')) return;
  let stored: any;
  Object.defineProperty(window, 'iD', {
    configurable: true,
    enumerable: true,
    get() {
      return stored;
    },
    set(value) {
      stored = wrapNamespace(value);
    },
  });
}

export function wrapIdContext(raw: any): EditorContext {
  let batch: any = null;
  return {
    raw,
    lib: window.iD,
    graph: () => raw.graph(),
    history: () => raw.history(),
    perform: (...args) => {
      if (batch && batch.count++ > 0) return raw.replace(...args);
      return raw.perform(...args);
    },
    /** Runs fn so that every perform inside it becomes one undo step. */
    batch: (fn) => {
      batch = { count: 0, select: null };
      try {
        fn();
      } finally {
        const pending = batch.select;
        batch = null;
        if (pending) raw.enter(window.iD.modeSelect(raw, pending));
      }
    },
    select: (ids) => {
      if (batch) batch.select = ids;
      else raw.enter(window.iD.modeSelect(raw, ids));
    },
    projection: raw.projection,
    project: (loc) => raw.projection(loc),
    mapNode: () => raw.container().select('.main-map').node(),
    /** Opens the editor's own context menu at a point of the map, in map pixels. */
    showMenu: (point, loc, operations) => raw.ui().showEditMenu(point, 'touch', operations),
    closeMenu: () => raw.ui().closeEditMenu(),
  };
}

export function wrapRapidContext(raw: any, rapid: any): EditorContext {
  const editor = raw.systems.editor;
  const Extent = raw.viewport.visibleExtent().constructor;
  let batch: any = null;
  return {
    raw,
    lib: {
      osmNode: rapid.osmNode,
      osmWay: rapid.osmWay,
      osmRelation: rapid.osmRelation,
      actionDeleteRelation: rapid.actionDeleteRelation,
      actionAddEntity: rapid.actionAddEntity,
      actionDeleteWay: rapid.actionDeleteWay,
      geoExtent: Extent,
    },
    graph: () => editor.staging.graph,
    history: () => ({ intersects: (extent) => editor.intersects(extent) }),
    perform: (...args) => {
      const last = args[args.length - 1];
      const annotation = typeof last === 'string' ? args.pop() : '';
      editor.perform(...args);
      if (batch) {
        batch.annotation = annotation || batch.annotation;
        batch.performed = true;
      } else {
        editor.commit({ annotation, selectedIDs: [] });
      }
    },
    /** Runs fn so that every perform inside it becomes one undo step. */
    batch: (fn) => {
      batch = { annotation: '', performed: false, select: null };
      try {
        fn();
      } finally {
        const done = batch;
        batch = null;
        if (done.performed) editor.commit({ annotation: done.annotation, selectedIDs: [] });
        if (done.select) raw.enter('select-osm', { selection: { osm: done.select } });
      }
    },
    select: (ids) => {
      if (batch) batch.select = ids;
      else raw.enter('select-osm', { selection: { osm: ids } });
    },
    projection: { invert: (point: Point) => raw.viewport.unproject(point) },
    project: (loc) => raw.viewport.project(loc),
    mapNode: () =>
      Array.from(document.querySelectorAll('.supersurface canvas')).find(
        (el) => el.getBoundingClientRect().width > 0,
      ) || document.querySelector('.main-map'),
    showMenu: (point, loc, operations) => {
      const ui = raw.systems.ui;
      ui.EditMenu.close();
      ui.EditMenu.anchorLoc(loc).triggerType('touch').operations(operations);
      ui.Overmap.$parent.call(ui.EditMenu);
    },
    closeMenu: () => {
      raw.systems.ui.EditMenu.close();
      const stale = document.querySelector('.over-map .edit-menu');
      if (stale) stale.remove();
    },
  };
}

let wrapped: any = null;

export function getContext(): EditorContext | null {
  const rapidRaw = window.rapidContext;
  const rapid = window.Rapid;
  if (rapidRaw && rapid && rapidRaw.systems && rapidRaw.systems.editor && rapidRaw.viewport) {
    if (!wrapped || wrapped.raw !== rapidRaw) wrapped = wrapRapidContext(rapidRaw, rapid);
    return wrapped;
  }
  const candidate = window.__buildingPickerContext || window.context || window.id || null;
  const ready =
    candidate &&
    typeof candidate.perform === 'function' &&
    typeof candidate.enter === 'function' &&
    candidate.projection &&
    typeof window.iD === 'object';
  if (!ready) return null;
  if (!wrapped || wrapped.raw !== candidate) wrapped = wrapIdContext(candidate);
  return wrapped;
}
