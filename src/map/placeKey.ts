/** About 1 km: 0.01 degree of latitude is 1.1 km, and less of longitude away from the equator. */
const GRID = 0.01;

/** The grid cell a coordinate falls in, as "lat,lon" with two decimals (see places.ts). */
export function placeKey(latitude: number, longitude: number): string {
  const snap = (v: number) => {
    const s = (Math.round(v / GRID) * GRID).toFixed(2);
    // -0.00 and 0.00 are the same cell.
    return s === "-0.00" ? "0.00" : s;
  };
  return `${snap(latitude)},${snap(longitude)}`;
}
