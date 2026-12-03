import test from 'node:test';
import assert from 'node:assert/strict';
import { createLotSchema } from '../src/modules/lots/lot.validation.js';

// 02/12/2026 (QĐ-01): a lot created at inspection is verified from the carton label.
const body = (fields) => ({
  productId: '64b7f0000000000000000001', manufacturerLot: 'A1', identificationStatus: 'VERIFIED',
  tone: 'B08', calibre: 'C2', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  ...fields,
});
const parse = (fields) => createLotSchema.safeParse({ params: {}, query: {}, body: body(fields) });
const issueAt = (result, field) => result.error?.issues.some((issue) => issue.path.join('.') === `body.${field}`);

test('lot number trims, collapses repeated inner spaces, and rejects blank input', () => {
  const result = parse({ manufacturerLot: '  AB   12 \t C  ' });
  assert.equal(result.success, true);
  assert.equal(result.data.body.manufacturerLot, 'AB 12 C');
  assert.equal(issueAt(parse({ manufacturerLot: '   \t  ' }), 'manufacturerLot'), true);
});

test('a verified lot requires tone and calibre', () => {
  assert.equal(parse({}).success, true);
  for (const field of ['tone', 'calibre']) {
    assert.equal(issueAt(parse({ [field]: undefined }), field), true, `${field} missing`);
    assert.equal(issueAt(parse({ [field]: null }), field), true, `${field} null`);
    assert.equal(issueAt(parse({ [field]: '   ' }), field), true, `${field} blank`);
  }
});

test('an unknown lot may still omit tone and calibre', () => {
  assert.equal(parse({ identificationStatus: 'UNKNOWN', tone: undefined, calibre: undefined }).success, true);
});
