// 10-Letter Secret Cost Price Code Encoder (Offline)
// Default mapping: 1=A, 2=B, 3=C, 4=D, 5=E, 6=F, 7=G, 8=H, 9=I, 0=J
// Customers see only the Selling Price on barcode labels; the shopkeeper sees the secret Cost Code.

export const DEFAULT_PRICE_CODE_CIPHER = 'ABCDEFGHIJ';
const DIGIT_ORDER = '1234567890';

/**
 * Returns a clean 10-character uppercase cipher string for digits 1234567890.
 * Falls back to DEFAULT_PRICE_CODE_CIPHER if input is empty or not 10 unique ASCII chars.
 */
export function normalizePriceCodeCipher(raw?: string | null): string {
  const clean = (raw || '').toUpperCase().replace(/[^A-Z0-9!@#$%&*]/g, '');
  if (clean.length !== 10) return DEFAULT_PRICE_CODE_CIPHER;
  const unique = new Set(clean.split(''));
  if (unique.size !== 10) return DEFAULT_PRICE_CODE_CIPHER;
  return clean;
}

/**
 * Checks whether a user-supplied cipher string is valid (exactly 10 unique characters).
 */
export function isValidPriceCodeCipher(raw: string): boolean {
  const clean = (raw || '').toUpperCase().replace(/[^A-Z0-9!@#$%&*]/g, '');
  return clean.length === 10 && new Set(clean.split('')).size === 10;
}

/**
 * Encodes a numeric cost amount (e.g. 125 or 45.50) into its secret Price Code.
 * Trailing .00 is omitted for clean compact labels (e.g. 100.00 -> AJJ, 12.50 -> AB.E).
 */
export function encodePriceCode(amount: number, cipher?: string | null): string {
  if (!Number.isFinite(amount) || amount <= 0) return '';
  const mapStr = normalizePriceCodeCipher(cipher);
  const formatted = amount.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
  let out = '';
  for (const ch of formatted) {
    const idx = DIGIT_ORDER.indexOf(ch);
    if (idx >= 0) out += mapStr[idx];
    else out += ch;
  }
  return out;
}

/**
 * Decodes a secret Price Code back to its numeric cost (useful for shopkeeper verification).
 */
export function decodePriceCode(code: string, cipher?: string | null): number | null {
  const mapStr = normalizePriceCodeCipher(cipher);
  const clean = (code || '').toUpperCase().trim();
  if (!clean) return null;
  let numStr = '';
  for (const ch of clean) {
    if (ch === '.') {
      numStr += '.';
      continue;
    }
    const idx = mapStr.indexOf(ch);
    if (idx < 0) return null;
    numStr += DIGIT_ORDER[idx];
  }
  const n = Number(numStr);
  return Number.isFinite(n) ? n : null;
}

/**
 * Returns human-readable legend: "1=A  2=B  3=C  4=D  5=E  6=F  7=G  8=H  9=I  0=J"
 */
export function formatPriceCodeLegend(cipher?: string | null): string {
  const mapStr = normalizePriceCodeCipher(cipher);
  return DIGIT_ORDER.split('')
    .map((d, i) => `${d}=${mapStr[i]}`)
    .join('  ');
}
