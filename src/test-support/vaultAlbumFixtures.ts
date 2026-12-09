import { encodeCitiesBin, type CityColumns } from "@/lib/placesCore.generated";

/** Three towns: Lisbon, Porto and Faro (test data for the Vault album tests). */
export function tinyCities(): CityColumns {
  const towns = [
    { name: "Lisbon", lat: 38.7223, lon: -9.1393, tier: 5 },
    { name: "Porto", lat: 41.1579, lon: -8.6291, tier: 4 },
    { name: "Faro", lat: 37.0194, lon: -7.9304, tier: 3 },
  ];
  const coords = new Int32Array(towns.length * 2);
  towns.forEach((t, i) => {
    coords[i * 2] = Math.round(t.lat * 1e4);
    coords[i * 2 + 1] = Math.round(t.lon * 1e4);
  });
  return {
    count: towns.length,
    names: towns.map((t) => t.name),
    coords,
    countryCodes: "PTPTPT",
    popTiers: towns.map((t) => String.fromCharCode(48 + t.tier)).join(""),
    bigCities: [],
    countries: { PT: "Portugal" },
  };
}

export function tinyCitiesBin(): Uint8Array {
  return encodeCitiesBin(tinyCities());
}
