import { forwardRef, useImperativeHandle, type ReactNode, type Ref } from "react";
import { View } from "react-native";

/**
 * @maplibre/maplibre-react-native under jest. The real one is a native view
 * (and ships untranspiled), so this draws plain views that keep their props:
 * a test can read the style, the pins and the layers a map was given, press
 * the source, and see what the camera was asked to do. Wired up in
 * jest-setup.ts.
 */
export const mapLibreMock = {
  camera: { jumpTo: jest.fn(), easeTo: jest.fn(), flyTo: jest.fn(), fitBounds: jest.fn(), zoomTo: jest.fn() },
  source: {
    getClusterExpansionZoom: jest.fn(async (_clusterId: number): Promise<number> => 5),
    getClusterLeaves: jest.fn(async (_clusterId: number, _limit: number, _offset: number): Promise<unknown[]> => []),
  },
};

/** The offscreen snapshotter: resolves a tiny PNG data URI unless a test says otherwise. */
export const StaticMapImageManager = {
  createImage: jest.fn(async (_options: Record<string, unknown>): Promise<string> => "data:image/png;base64,iVBORw0KGgo="),
};

export function Map(props: { children?: ReactNode; testID?: string } & Record<string, unknown>) {
  const { children, ...rest } = props;
  return <View {...rest}>{children}</View>;
}

export const Camera = forwardRef(function Camera(props: Record<string, unknown>, ref: Ref<unknown>) {
  useImperativeHandle(ref, () => mapLibreMock.camera);
  return <View testID="map-camera" {...props} />;
});

export const GeoJSONSource = forwardRef(function GeoJSONSource(
  props: { children?: ReactNode; id?: string } & Record<string, unknown>,
  ref: Ref<unknown>,
) {
  useImperativeHandle(ref, () => mapLibreMock.source);
  const { children, id, ...rest } = props;
  return <View testID={`map-source-${id}`} {...rest}>{children}</View>;
});

export function Layer(props: { id?: string } & Record<string, unknown>) {
  const { id, ...rest } = props;
  return <View testID={`map-layer-${id}`} {...rest} />;
}
