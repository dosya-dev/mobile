/**
 * A CSV body parsed into something a table can render.
 *
 * Hand-rolled rather than a dependency: the grammar that matters here is
 * quoted fields, embedded delimiters, escaped quotes and embedded newlines -
 * about forty lines - and the body is already capped at 200KB by the preview
 * fetch, so streaming performance is not a concern.
 */

export interface CsvTable {
  /** The first row. Rendered emphasised; most real CSVs lead with names. */
  header: string[];
  rows: string[][];
  /** Rows beyond the render cap, dropped from `rows` but counted honestly. */
  truncatedRows: number;
  /** The widest record's width, counted honestly even past the render cap. */
  columns: number;
  /** How many columns `header` and every row carry: `columns`, capped at MAX_CSV_RENDER_COLUMNS. */
  renderedColumns: number;
  delimiter: "," | ";" | "\t";
}

/**
 * Enough for any spreadsheet a phone screen can be useful for; a 200KB body
 * can hold tens of thousands of short rows, and rendering them all turns the
 * first paint into seconds of layout for rows nobody will scroll to.
 */
export const MAX_CSV_RENDER_ROWS = 300;

/**
 * Columns get the same treatment as rows. Each rendered cell is a native
 * view, so a 200KB line of commas (100 000 empty columns) would otherwise
 * build hundreds of thousands of views for a table nobody can scroll across.
 * The header still reports the real column count.
 */
export const MAX_CSV_RENDER_COLUMNS = 50;

/**
 * The delimiter is whichever candidate appears most in the first line,
 * counted OUTSIDE quotes - a title like "Surname, first name" must not vote
 * for comma. Ties go tab, then semicolon: a tab in line one is near-proof of
 * TSV, while semicolon-delimited files (the European Excel default) usually
 * contain commas as decimal separators.
 */
function sniffDelimiter(firstLine: string): "," | ";" | "\t" | null {
  const counts: Record<string, number> = { "\t": 0, ";": 0, ",": 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  for (const d of ["\t", ";", ","] as const) {
    if (counts[d] > 0 && counts[d] >= counts[","] && counts[d] >= counts[";"]) return d;
  }
  return null;
}

/**
 * RFC 4180-ish field splitter: quotes, "" escapes, newlines inside quotes.
 *
 * One pass, and it keeps only what can be rendered: the first `maxRecords`
 * non-empty records, each cut to `maxFields` fields. The rest are counted
 * (records, and each record's full width) but not stored.
 */
function splitRecords(
  text: string,
  delimiter: string,
  maxRecords: number,
  maxFields: number,
): { records: string[][]; total: number; widest: number } {
  const records: string[][] = [];
  let total = 0;
  let widest = 0;
  let row: string[] = [];
  let width = 0;
  let firstEmpty = true;
  let field = "";
  let inQuotes = false;

  const pushField = () => {
    if (width < maxFields && total < maxRecords) row.push(field);
    if (width === 0) firstEmpty = field === "";
    width++;
    field = "";
  };
  const pushRow = () => {
    pushField();
    // A trailing newline produces one phantom empty record; drop empties.
    if (width > 1 || !firstEmpty) {
      if (total < maxRecords) records.push(row);
      total++;
      if (width > widest) widest = width;
    }
    row = [];
    width = 0;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === "\n") {
      pushRow();
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field !== "" || width > 0) pushRow();
  return { records, total, widest };
}

/**
 * Null means "this is not usefully a table" - no delimiter, or a single
 * column - and the caller should fall back to the plain text card, which
 * renders any of those degenerate shapes perfectly well.
 */
export function parseCsvTable(text: string): CsvTable | null {
  const body = text.replace(/^\uFEFF/, ""); // Excel exports lead with a BOM
  const firstLine = body.slice(0, body.indexOf("\n") < 0 ? body.length : body.indexOf("\n"));
  const delimiter = sniffDelimiter(firstLine);
  if (!delimiter) return null;

  const { records, total, widest: columns } = splitRecords(body, delimiter, MAX_CSV_RENDER_ROWS + 1, MAX_CSV_RENDER_COLUMNS);
  if (total < 2) return null;
  if (columns < 2) return null;

  const renderedColumns = Math.min(columns, MAX_CSV_RENDER_COLUMNS);
  const padded = records.map((r) =>
    r.length === renderedColumns ? r : [...r, ...Array<string>(renderedColumns - r.length).fill("")],
  );
  const [header, ...rows] = padded;
  return {
    header,
    rows,
    truncatedRows: total - 1 - rows.length,
    columns,
    renderedColumns,
    delimiter,
  };
}
