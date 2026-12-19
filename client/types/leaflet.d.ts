declare module "leaflet" {
  export type LatLngExpression =
    | [number, number]
    | {
        lat: number;
        lng: number;
      };

  export type LatLngBoundsExpression = [LatLngExpression, LatLngExpression];

  export interface LatLng {
    lat: number;
    lng: number;
  }

  export interface LeafletMouseEvent {
    latlng: LatLng;
  }

  export interface LatLngBounds {
    contains(latlng: LatLngExpression): boolean;
  }

  export interface FitBoundsOptions {
    padding?: [number, number];
  }

  export interface ZoomPanOptions {
    animate?: boolean;
    duration?: number;
  }

  export interface MapOptions {
    center?: LatLngExpression;
    zoom?: number;
    scrollWheelZoom?: boolean | "center";
  }

  export interface TileLayerOptions {
    attribution?: string;
    maxZoom?: number;
  }

  export interface DivIconOptions {
    className?: string;
    html?: string | HTMLElement | false;
    iconSize?: [number, number];
    iconAnchor?: [number, number];
    popupAnchor?: [number, number];
  }

  export interface MarkerOptions {
    icon?: Icon | DivIcon;
    title?: string;
    zIndexOffset?: number;
  }

  export interface Layer {
    addTo(map: Map | LayerGroup): this;
    remove(): this;
  }

  export class Icon {}
  export class DivIcon extends Icon {}

  export class Marker<P = unknown> implements Layer {
    options: MarkerOptions;
    feature?: P;
    addTo(map: Map | LayerGroup): this;
    remove(): this;
    bindPopup(content: string | HTMLElement): this;
    setLatLng(latlng: LatLngExpression): this;
  }

  export class LayerGroup implements Layer {
    addTo(map: Map | LayerGroup): this;
    remove(): this;
    clearLayers(): this;
    addLayer(layer: Layer): this;
  }

  export class Map {
    getCenter(): LatLng;
    getZoom(): number;
    getBounds(): LatLngBounds;
    invalidateSize(animate?: boolean): this;
    flyTo(latlng: LatLngExpression, zoom?: number, options?: ZoomPanOptions): this;
    setView(latlng: LatLngExpression, zoom?: number, options?: ZoomPanOptions): this;
    on(event: "click", handler: (evt: LeafletMouseEvent) => void): this;
    on(event: string, handler: () => void): this;
    off(event: "click", handler?: (evt: LeafletMouseEvent) => void): this;
    off(event: string, handler?: () => void): this;
    remove(): void;
  }

  export class TileLayer implements Layer {
    addTo(map: Map | LayerGroup): this;
    remove(): this;
  }

  export function map(element: HTMLElement, options?: MapOptions): Map;
  export function tileLayer(urlTemplate: string, options?: TileLayerOptions): TileLayer;
  export function layerGroup(): LayerGroup;
  export function marker(latlng: LatLngExpression, options?: MarkerOptions): Marker;
  export function divIcon(options?: DivIconOptions): DivIcon;

  const L: {
    map: (element: HTMLElement, options?: MapOptions) => Map;
    tileLayer: (urlTemplate: string, options?: TileLayerOptions) => TileLayer;
    layerGroup: () => LayerGroup;
    marker: (latlng: LatLngExpression, options?: MarkerOptions) => Marker;
    divIcon: (options?: DivIconOptions) => DivIcon;
    Icon: {
      Default: {
        prototype: {
          _getIconUrl?: () => string;
        };
        mergeOptions: (options: Record<string, string>) => void;
      };
    };
  };

  export default L;
}
