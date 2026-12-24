/**
 * One spelling for every way a word can be typed or stored, for matching names
 * in the page as the server's search does: composed letters (a Mac stores "ü"
 * as two characters), Turkish İ, I, ı and i as one letter, small letters, one
 * Greek sigma. Accents still count.
 */
export function foldForMatch(text: string): string {
  return text.normalize("NFC").replace(/İ/g, "i").toLowerCase().normalize("NFC").replace(/i\u0307|ı/g, "i").replace(/ς/g, "σ");
}
