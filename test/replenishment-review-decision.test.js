import test from 'node:test';
import assert from 'node:assert/strict';
import { listQuerySchema, reviewReplenishmentSchema } from '../src/modules/replenishments/replenishment.validation.js';

// 02/12/2026 (QĐ-05): Owner review of RR approves, rejects or requests changes.
const decisionIssue = (decision) => reviewReplenishmentSchema
  .safeParse({ params: {}, query: {}, body: { decision } })
  .error?.issues.some((issue) => issue.path.join('.') === 'body.decision');

const listDecisionIssue = (approvalDecision) => listQuerySchema
  .safeParse({ approvalDecision })
  .error?.issues.some((issue) => issue.path.join('.') === 'approvalDecision') ?? false;

test('RR review accepts APPROVE/REJECT/REVISE and refuses other decisions', () => {
  assert.equal(decisionIssue('APPROVE'), false);
  assert.equal(decisionIssue('REJECT'), false);
  assert.equal(decisionIssue('REVISE'), false);
  assert.equal(decisionIssue('RETURN'), true);
});

test('RR list filter accepts REVISE alongside APPROVE/REJECT/NONE', () => {
  for (const decision of ['APPROVE', 'REJECT', 'REVISE', 'NONE']) {
    assert.equal(listDecisionIssue(decision), false, `expected ${decision} to be accepted`);
  }
  assert.equal(listDecisionIssue('RETURN'), true);
});

// 03/12/2026: the Owner no longer enters accepted quantities; the review body carries the decision only.
const reviewBody = (fields = {}) => reviewReplenishmentSchema.safeParse({
  params: { id: '0123456789abcdef01234567' },
  query: {},
  body: { expectedVersion: 2, operationKey: 'review-key', decision: 'APPROVE', reason: 'Đủ căn cứ', ...fields },
});

test('RR review accepts each decision without per-line quantities', () => {
  for (const decision of ['APPROVE', 'REJECT', 'REVISE']) {
    const parsed = reviewBody({ decision });
    assert.equal(parsed.success, true, `expected ${decision} to be accepted`);
    assert.equal('lines' in parsed.data.body, false);
  }
});

test('RR review refuses the removed lines field', () => {
  const parsed = reviewBody({ lines: [{ lineId: '0123456789abcdef01234568', approvedQtyBase: '5' }] });
  assert.equal(parsed.success, false);
  assert.ok(parsed.error.issues.some((issue) => issue.code === 'unrecognized_keys' && issue.keys.includes('lines')));
});
