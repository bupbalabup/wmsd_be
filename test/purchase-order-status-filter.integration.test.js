// PLAN_chuan_hoa_trang_thai_2026-12-08.md S2: the PO list tab "Hoàn thành" sends status=COMPLETED,CLOSED, so
// GET /purchase-orders accepts several comma-separated statuses. A single status keeps its old behaviour.
// Run: RUN_NATIVE_API_TESTS=1 node --test test/purchase-order-status-filter.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { enabled, openDatabase, closeDatabase, createFixture, createPurchaseOrder, startApi, rows } from './helpers/phase4-fixture.js';

describe('GET /purchase-orders — lọc nhiều trạng thái', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;
  const ids = {};
  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    fx = await createFixture();
    for (const status of ['OPEN', 'COMPLETED', 'CLOSED', 'CANCELLED'])
      ids[status] = String((await createPurchaseOrder(fx, { status }))._id);
  });
  after(async () => {
    try {
      await stopApi?.();
    } finally {
      await closeDatabase();
    }
  });

  const list = async (status) => {
    const query = new URLSearchParams({ warehouseId: String(fx.warehouse._id), status, limit: '50' });
    const res = await api('GET', `/purchase-orders?${query}`, undefined, fx.accountant);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return rows(res.body).map((po) => String(po._id ?? po.id)).sort();
  };

  test('status=COMPLETED,CLOSED trả về đúng đơn đã nhận đủ và đã đóng', async () => {
    assert.deepEqual(await list('COMPLETED,CLOSED'), [ids.COMPLETED, ids.CLOSED].sort());
  });

  test('một trạng thái vẫn lọc như cũ', async () => {
    assert.deepEqual(await list('CLOSED'), [ids.CLOSED]);
    assert.deepEqual(await list('OPEN'), [ids.OPEN]);
  });
});
