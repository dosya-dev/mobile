import { foldForMatch } from "./fold";

const FOUND: [string, string[]][] = [
  ["İstanbul raporu.pdf", ["istanbul", "Istanbul", "İSTANBUL", "İstanbul".normalize("NFD"), "İstanbul".toLowerCase()]],
  ["İstanbul raporu.pdf".normalize("NFD"), ["istanbul", "İstanbul"]],
  ["Diyarbakır.pdf", ["DİYARBAKIR", "Diyarbakir"]],
  ["IŞIK.txt", ["ışık", "Işık"]],
  ["Überblick.txt".normalize("NFD"), ["überblick", "ÜBERBLICK"]],
  ["ΙΣΟΛΟΓΙΣΜΟΣ.xlsx", ["ισολογισμος", "ισολογισμοσ"]],
];

it.each(FOUND)("%s is found by what people type for it", (name, queries) => {
  for (const q of queries) expect(foldForMatch(name)).toContain(foldForMatch(q));
});
