export {};

declare global {
  interface Window {
    /** The iD namespace, wrapped so the editor context can be captured. */
    iD?: any;
    /** The Rapid namespace. */
    Rapid?: any;
    /** The Rapid context. */
    rapidContext?: any;
    /** Other names under which an editor context may be published. */
    context?: any;
    id?: any;
    __buildingPickerContext?: any;
    /** Test hooks. */
    __buildingPickerExpose?: boolean;
    __buildingPickerApi?: Record<string, unknown>;
  }
}
