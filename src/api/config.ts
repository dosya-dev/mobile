export const API_BASE_URL =
  process.env.EXPO_PUBLIC_API_BASE_URL ?? "https://api.dosya.dev";

/** The web app's origin (pages the app loads, such as the Personas face reader). */
export const WEB_ORIGIN =
  process.env.EXPO_PUBLIC_WEB_ORIGIN ?? "https://app.dosya.dev";

/**
 * Origins the ONLYOFFICE editor may load its api.js from. The API names the
 * document server in each editor config; anything off this list is refused.
 * EXPO_PUBLIC_DOCUMENT_SERVER_ORIGINS (comma-separated) adds origins for a
 * development or staging document server.
 */
export const DOCUMENT_SERVER_ORIGINS: readonly string[] = [
  "https://docs.dosya.dev",
  ...String(process.env.EXPO_PUBLIC_DOCUMENT_SERVER_ORIGINS ?? "")
    .split(",")
    .map((o: string) => o.trim().toLowerCase().replace(/\/+$/, ""))
    .filter((o: string) => o.startsWith("https://")),
];
