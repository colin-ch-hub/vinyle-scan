// Barcode helpers: normalisation and checksum validation for the
// EAN/UPC codes printed on record sleeves.

/** Strip everything that is not a digit. */
export function normalizeBarcode(raw) {
  return String(raw ?? '').replace(/\D/g, '');
}

/**
 * GS1 check digit test, shared by EAN-8, UPC-A (12), EAN-13 and GTIN-14.
 * The digit weights alternate 3,1,3,1... starting from the right, check digit excluded.
 */
export function hasValidCheckDigit(code) {
  if (!/^\d+$/.test(code) || code.length < 2) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) {
    sum += digits[i] * w;
  }
  return (10 - (sum % 10)) % 10 === check;
}

/** Returns a description of the code: { code, kind, valid }. */
export function describeBarcode(raw) {
  const code = normalizeBarcode(raw);
  const kinds = { 8: 'EAN-8', 12: 'UPC-A', 13: 'EAN-13', 14: 'GTIN-14' };
  const kind = kinds[code.length] ?? null;
  return { code, kind, valid: kind !== null && hasValidCheckDigit(code) };
}

/**
 * The same physical barcode is stored as UPC-A (12 digits) by some databases
 * and as EAN-13 (with a leading 0) by others. Return every spelling worth querying.
 */
export function barcodeVariants(raw) {
  const code = normalizeBarcode(raw);
  const variants = new Set([code]);
  if (code.length === 12) variants.add('0' + code);
  if (code.length === 13 && code.startsWith('0')) variants.add(code.slice(1));
  return [...variants].filter(Boolean);
}
