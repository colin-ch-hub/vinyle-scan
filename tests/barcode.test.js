import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBarcode, hasValidCheckDigit, describeBarcode, barcodeVariants } from '../js/barcode.js';

test('normalizeBarcode keeps digits only', () => {
  assert.equal(normalizeBarcode(' 5 099902-987125 '), '5099902987125');
  assert.equal(normalizeBarcode(null), '');
});

test('check digits', () => {
  assert.ok(hasValidCheckDigit('5099902987125')); // EAN-13
  assert.ok(hasValidCheckDigit('075678164125')); // UPC-A
  assert.ok(hasValidCheckDigit('96385074')); // EAN-8
  assert.ok(!hasValidCheckDigit('5099902987126'));
  assert.ok(!hasValidCheckDigit('abc'));
});

test('describeBarcode', () => {
  assert.deepEqual(describeBarcode('5099902987125'), { code: '5099902987125', kind: 'EAN-13', valid: true });
  assert.deepEqual(describeBarcode('12345'), { code: '12345', kind: null, valid: false });
});

test('barcodeVariants covers UPC-A and EAN-13 spellings', () => {
  assert.deepEqual(barcodeVariants('075678164125'), ['075678164125', '0075678164125']);
  assert.deepEqual(barcodeVariants('0075678164125'), ['0075678164125', '075678164125']);
  assert.deepEqual(barcodeVariants('5099902987125'), ['5099902987125']);
});
