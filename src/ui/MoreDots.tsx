import { View } from "react-native";

/**
 * The three dots of a row's "more" button, as three plain views.
 *
 * A list row draws one of these per file. As a vector icon it was an SVG view
 * tree per row, and drawing those was about an eighth of the UI thread's time
 * in a scroll of a long folder on a Galaxy A06 (profiled 11-29). The same
 * picture as the icon it replaces: dots a sixth of the box wide, their centres
 * 7/24 of the box apart.
 */
export function MoreDots({ size, color, testID }: { size: number; color: string; testID?: string }) {
  const dot = size / 6;
  const gap = (size * 7) / 24 - dot;
  const style = { width: dot, height: dot, borderRadius: dot / 2, backgroundColor: color };
  return (
    <View testID={testID} style={{ width: size, height: size, flexDirection: "row", alignItems: "center", justifyContent: "center", gap }}>
      <View style={style} />
      <View style={style} />
      <View style={style} />
    </View>
  );
}
