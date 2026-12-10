/**
 * Shared Excel-compatible clipboard parsing & copy helpers for Big Data inline spreadsheets.
 * Works reliably on both secure HTTPS and self-signed HTTPS ("Not secure") / HTTP origins
 * by consuming native clipboard events (e.clipboardData) with HTML table & execCommand fallbacks.
 */

export type DetectedNumberLocale = "id" | "en" | "auto";

const MONTH_LOOKUP: Record<string, number> = {
  "1": 1, "01": 1, jan: 1, january: 1, januari: 1,
  "2": 2, "02": 2, feb: 2, february: 2, februari: 2,
  "3": 3, "03": 3, mar: 3, march: 3, maret: 3,
  "4": 4, "04": 4, apr: 4, april: 4,
  "5": 5, "05": 5, may: 5, mei: 5,
  "6": 6, "06": 6, jun: 6, june: 6, juni: 6,
  "7": 7, "07": 7, jul: 7, july: 7, juli: 7,
  "8": 8, "08": 8, aug: 8, august: 8, agu: 8, agt: 8, agustus: 8,
  "9": 9, "09": 9, sep: 9, sept: 9, september: 9,
  "10": 10, oct: 10, october: 10, okt: 10, oktober: 10,
  "11": 11, nov: 11, november: 11, nop: 11, nopember: 11,
  "12": 12, dec: 12, december: 12, des: 12, desember: 12
};

/**
 * RFC-4180 style TSV parser compatible with Microsoft Excel, Google Sheets, LibreOffice & WPS.
 * Preserves embedded newlines and tabs inside quoted cells (`"line 1\nline 2"`),
 * unescapes doubled quotes (`""` -> `"`), and drops only Excel's single trailing newline.
 */
export function parseTsvMatrix(raw: string): string[][] {
  if (!raw) return [];
  const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }

  // Push final cell/row unless it is solely the trailing newline emitted by Excel (`a\nb\n`)
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

/**
 * Fallback parser for `text/html` clipboard payloads containing a `<table>` (Excel/WPS/web).
 */
export function parseHtmlTableMatrix(html: string): string[][] {
  if (!html || typeof DOMParser === "undefined") return [];
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("table");
    if (!table) return [];
    const trs = Array.from(table.querySelectorAll("tr"));
    const grid: string[][] = [];
    const occupied = new Set<string>();

    trs.forEach((tr, r) => {
      if (!grid[r]) grid[r] = [];
      let c = 0;
      const cells = Array.from(tr.querySelectorAll("td, th"));
      for (const td of cells) {
        while (occupied.has(`${r}:${c}`)) c++;
        const text = (td.textContent ?? "").replace(/\u00A0/g, " ").replace(/\r\n/g, "\n").trim();
        const rs = Math.max(1, Number.parseInt(td.getAttribute("rowspan") || "1", 10) || 1);
        const cs = Math.max(1, Number.parseInt(td.getAttribute("colspan") || "1", 10) || 1);
        for (let rr = r; rr < r + rs; rr++) {
          if (!grid[rr]) grid[rr] = [];
          for (let cc = c; cc < c + cs; cc++) {
            occupied.add(`${rr}:${cc}`);
            grid[rr][cc] = rr === r && cc === c ? text : "";
          }
        }
        c += cs;
      }
    });

    return grid.filter((r) => r && r.length > 0).map((r) => r.map((v) => v ?? ""));
  } catch {
    return [];
  }
}

export interface ClipboardMergeSpan {
  r: number;
  c: number;
  rowSpan: number;
  colSpan: number;
}

/**
 * Extracts merged cell spans (`rowspan` / `colspan` > 1) from Excel / Sheets `text/html` clipboard tables.
 */
export function extractClipboardMerges(dt: DataTransfer | null | undefined): ClipboardMergeSpan[] {
  if (!dt || typeof DOMParser === "undefined") return [];
  const html = dt.getData("text/html") || "";
  if (!html || !/rowspan|colspan/i.test(html)) return [];
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("table");
    if (!table) return [];
    const trs = Array.from(table.querySelectorAll("tr"));
    const occupied = new Set<string>();
    const spans: ClipboardMergeSpan[] = [];

    trs.forEach((tr, r) => {
      let c = 0;
      const cells = Array.from(tr.querySelectorAll("td, th"));
      for (const cell of cells) {
        while (occupied.has(`${r}:${c}`)) c++;
        const rs = Math.max(1, Number.parseInt(cell.getAttribute("rowspan") || "1", 10) || 1);
        const cs = Math.max(1, Number.parseInt(cell.getAttribute("colspan") || "1", 10) || 1);
        for (let rr = r; rr < r + rs; rr++) {
          for (let cc = c; cc < c + cs; cc++) {
            occupied.add(`${rr}:${cc}`);
          }
        }
        if (rs > 1 || cs > 1) {
          spans.push({ r, c, rowSpan: rs, colSpan: cs });
        }
        c += cs;
      }
    });
    return spans;
  } catch {
    return [];
  }
}

/**
 * Extracts a 2D cell matrix from a browser DataTransfer (paste event).
 */
export function extractClipboardMatrix(dt: DataTransfer | null | undefined): string[][] {
  if (!dt) return [];
  const plain = dt.getData("text/plain") || dt.getData("text") || "";
  if (plain.length > 0) {
    const parsed = parseTsvMatrix(plain);
    if (parsed.length > 0) return parsed;
  }
  const html = dt.getData("text/html") || "";
  if (html.length > 0) {
    return parseHtmlTableMatrix(html);
  }
  return [];
}

/**
 * Sanitizes raw numeric string (removes quotes, currency markers, accounting parens, spaces).
 */
function stripNumericDecorations(raw: string): { core: string; negative: boolean } {
  let s = raw
    .replace(/[\u00A0\u200B\uFEFF]/g, " ")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();

  if (!s) return { core: "", negative: false };

  let negative = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  // Strip common Excel currency/unit markers and whitespace
  s = s.replace(/^(rp\.?|idr|usd|eur|us\$|\$|€)\s*/gi, "");
  s = s.replace(/\s*(rp\.?|idr|usd|eur|us\$|\$|€|%)$/gi, "");
  s = s.replace(/rp|idr|usd|\$|€|%/gi, "");
  s = s.replace(/\s+/g, "");

  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }

  return { core: s, negative };
}

/**
 * Detects whether a pasted batch of Excel numbers uses Indonesian (`1.234.567,89`)
 * or English/US (`1,234,567.89`) formatting.
 */
export function detectBatchNumberLocale(values: string[]): DetectedNumberLocale {
  let idScore = 0;
  let enScore = 0;

  for (const raw of values) {
    const { core } = stripNumericDecorations(raw);
    if (!core || !/\d/.test(core)) continue;
    if (/^[+-]?\d+([.,]\d+)?e[+-]?\d+$/i.test(core)) {
      if (core.includes(",")) idScore += 2;
      else if (core.includes(".")) enScore += 2;
      continue;
    }

    const hasDot = core.includes(".");
    const hasComma = core.includes(",");

    if (hasDot && hasComma) {
      if (core.lastIndexOf(",") > core.lastIndexOf(".")) idScore += 4;
      else enScore += 4;
    } else if (hasDot) {
      const parts = core.split(".");
      if (parts.length > 2 && parts.slice(1).every((p) => p.length === 3)) {
        idScore += 4;
      } else if (parts.length === 2) {
        if (parts[0] === "0" || parts[1].length !== 3) enScore += 2;
      }
    } else if (hasComma) {
      const parts = core.split(",");
      if (parts.length > 2 && parts.slice(1).every((p) => p.length === 3)) {
        enScore += 4;
      } else if (parts.length === 2) {
        if (parts[0] === "0" || parts[1].length !== 3) idScore += 2;
      }
    }
  }

  if (idScore > enScore) return "id";
  if (enScore > idScore) return "en";
  return "auto";
}

/**
 * Parses a numeric cell string copied from Excel or typed inline.
 * Supports EN (`4,473,980.25`), ID (`4.473.980,25`), accounting negatives `(1,250)`,
 * currency prefixes (`Rp`, `IDR`, `$`, `USD`), quotes, NBSP, and dash zeros (`-`).
 */
export function parseExcelNumber(
  raw: string,
  opts?: { locale?: DetectedNumberLocale; isInteger?: boolean; decimals?: number }
): number | null {
  const trimmed = raw.replace(/[\u00A0\u200B\uFEFF]/g, " ").trim();
  if (
    !trimmed ||
    trimmed === "-" ||
    trimmed === "–" ||
    trimmed === "—" ||
    /^#(n\/a|div\/0!|value!|ref!|name\?|num!)$/i.test(trimmed)
  ) {
    return null;
  }

  const { core, negative } = stripNumericDecorations(trimmed);
  if (!core || core === "-" || core === "–" || core === "—") return null;

  // Scientific notation (e.g. 1.25E+06 or 1,25E-04)
  if (/^\d+([.,]\d+)?e[+-]?\d+$/i.test(core)) {
    const n = Number(core.replace(",", "."));
    return Number.isFinite(n) ? (negative ? -Math.abs(n) : n) : null;
  }

  // Must contain only digits, dots, and commas
  if (!/^[\d.,]+$/.test(core)) return null;

  const locale = opts?.locale ?? "auto";
  const hasDot = core.includes(".");
  const hasComma = core.includes(",");
  let normalized = core;

  if (hasDot && hasComma) {
    if (core.lastIndexOf(",") > core.lastIndexOf(".")) {
      // Indonesian / EU: 1.234.567,89
      normalized = core.replace(/\./g, "").replace(",", ".");
    } else {
      // English / US: 1,234,567.89
      normalized = core.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = core.split(",");
    if (parts.length > 2) {
      normalized = core.replace(/,/g, "");
    } else {
      const [intPart, fracPart] = parts;
      const looksLikeThousands = fracPart.length === 3 && intPart !== "0" && intPart.length <= 3;
      if (locale === "id") {
        normalized = `${intPart}.${fracPart}`;
      } else if (locale === "en") {
        normalized = looksLikeThousands ? `${intPart}${fracPart}` : `${intPart}.${fracPart}`;
      } else if (looksLikeThousands && (opts?.decimals ?? 0) < 3) {
        normalized = `${intPart}${fracPart}`;
      } else {
        normalized = `${intPart}.${fracPart}`;
      }
    }
  } else if (hasDot) {
    const parts = core.split(".");
    if (parts.length > 2) {
      normalized = core.replace(/\./g, "");
    } else {
      const [intPart, fracPart] = parts;
      const looksLikeThousands = fracPart.length === 3 && intPart !== "0" && intPart.length <= 3;
      if (locale === "id") {
        normalized = looksLikeThousands ? `${intPart}${fracPart}` : `${intPart}.${fracPart}`;
      } else if (locale === "en") {
        normalized = `${intPart}.${fracPart}`;
      } else if (looksLikeThousands && opts?.isInteger) {
        normalized = `${intPart}${fracPart}`;
      } else {
        normalized = `${intPart}.${fracPart}`;
      }
    }
  }

  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return negative ? (n === 0 ? 0 : -Math.abs(n)) : n;
}

/**
 * Parses a month number (1..12) or month name (English/Indonesian, full or abbreviated).
 */
export function parseMonthValue(raw: string): number | null {
  const cleaned = raw
    .replace(/[\u00A0\u200B\uFEFF]/g, " ")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .toLowerCase();
  if (!cleaned) return null;
  if (MONTH_LOOKUP[cleaned] !== undefined) return MONTH_LOOKUP[cleaned];
  const n = Number(cleaned);
  if (Number.isInteger(n) && n >= 1 && n <= 12) return n;
  return null;
}

/**
 * Encodes a 2D string matrix to Excel-compatible TSV (quoting cells with tabs, newlines, or quotes).
 */
export function formatTsvMatrix(matrix: string[][]): string {
  return matrix
    .map((row) =>
      row
        .map((val) =>
          val.includes("\t") || val.includes("\n") || val.includes("\r") || val.includes('"')
            ? `"${val.replace(/"/g, '""')}"`
            : val
        )
        .join("\t")
    )
    .join("\n");
}

/**
 * Copies plain text to clipboard, falling back to `document.execCommand("copy")` on insecure contexts.
 */
export async function copyTextSafe(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof window !== "undefined" && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Computes paste fill dimensions following Excel/Google Sheets semantics:
 * - 1×1 clipboard fills entire selected block (`selRows × selCols`)
 * - 1×N clipboard tiles down across `selRows` (and across `selCols` if exact multiple)
 * - M×1 clipboard tiles right across `selCols` (and down `selRows` if exact multiple)
 * - Exact multiple tiles across selection
 * - Otherwise pastes the full `M × N` clipboard starting at the top-left corner `(r1, c1)`
 */
export function resolvePasteDimensions(
  srcRows: number,
  srcCols: number,
  selRows: number,
  selCols: number
): { targetRows: number; targetCols: number } {
  if (srcRows === 1 && srcCols === 1) {
    return { targetRows: Math.max(1, selRows), targetCols: Math.max(1, selCols) };
  }
  if (srcRows === 1 && selRows > 1) {
    const targetCols = selCols > srcCols && selCols % srcCols === 0 ? selCols : srcCols;
    return { targetRows: selRows, targetCols };
  }
  if (srcCols === 1 && selCols > 1) {
    const targetRows = selRows > srcRows && selRows % srcRows === 0 ? selRows : srcRows;
    return { targetRows, targetCols: selCols };
  }
  if (
    selRows >= srcRows &&
    selCols >= srcCols &&
    selRows % srcRows === 0 &&
    selCols % srcCols === 0
  ) {
    return { targetRows: selRows, targetCols: selCols };
  }
  return { targetRows: srcRows, targetCols: srcCols };
}

/**
 * Returns true if the target element is a native editable/form control outside our hidden clipboard proxy.
 */
export function isExternalEditableTarget(target: EventTarget | null, proxyEl: HTMLElement | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (proxyEl && target === proxyEl) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return false;
}
