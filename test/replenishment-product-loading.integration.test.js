import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { Product } from '../src/models/runtime.js';
import {
  createCartonLot,
  createPurchasingFixture,
  createWarehouse,
  id,
  key,
  purchasingEnabled,
  startPurchasingDatabase,
  stopPurchasingDatabase,
} from './fixtures/purchasing.js';

const run = (name, callback) => test(name, { skip: !purchasingEnabled }, callback);
const optionsPath = '/replenishments/options';
const productsPath = `${optionsPath}/products`;
let server;
let fixture;
let inactiveProduct;

test.before(async () => {
  if (!purchasingEnabled) return;
  await startPurchasingDatabase();
  fixture = await createPurchasingFixture();
  const inactiveWarehouse = await createWarehouse('RR-LOAD-INACTIVE', false);
  await createWarehouse('RR-LOAD-OUTSIDE');
  fixture.worker.warehouseIds.push(inactiveWarehouse._id);
  await fixture.worker.save();

  const { manufacturerCode, categoryId, color, baseUnit, heightMm } = fixture.product;
  const tile = { manufacturerCode, categoryId, color, baseUnit, heightMm, lengthMm: '745.5', widthMm: '315' };
  const tiles = await Product.insertMany([
    ...Array.from({ length: 22 }, (_, i) => ({ ...tile, sku: `RR-LAZY-${i}`, name: 'Gạch bộ sưu tập' })),
    { ...tile, sku: 'RR-LAZY-HIDDEN', name: 'Gạch bộ sưu tập', isActive: false },
  ]);
  inactiveProduct = tiles.at(-1);
  await createCartonLot(fixture, 'RR-LOAD-CARTON', 6, { validFrom: new Date(1000) });
  await createCartonLot(fixture, 'RR-LOAD-FUTURE', 8, { validFrom: new Date('2099-01-01') });

  server = createApp({ logRequests: false }).listen(0, '127.0.0.1');
  await once(server, 'listening');
});

test.after(async () => {
  if (!purchasingEnabled) return;
  try {
    if (server) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } finally {
    await stopPurchasingDatabase();
  }
});

async function get(path, actor = fixture.worker, expectedStatus = 200) {
  const token = jwt.sign({ userId: id(actor) }, process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const result = await response.json();
  assert.equal(response.status, expectedStatus, `GET ${path}: ${result.message}`);
  return result.data;
}

const search = (q, actor, expectedStatus) =>
  get(`${productsPath}?${new URLSearchParams({ q })}`, actor, expectedStatus);

run('create options read only active warehouses in the actor scope', async () => {
  const reads = new Set();
  const debug = mongoose.get('debug');
  mongoose.set('debug', (collectionName) => reads.add(collectionName));
  try {
    const data = await get(`${optionsPath}?mode=CREATE&warehousesOnly=true`);
    assert.deepEqual(data.warehouses.map(warehouse => warehouse.id), [id(fixture.warehouse)]);
    assert.equal(data.products, undefined);
    for (const collectionName of ['products', 'uoms', 'conversions']) {
      assert.equal(reads.has(collectionName), false, `Unexpected query on ${collectionName}`);
    }
  } finally {
    mongoose.set('debug', debug ?? false);
  }
});

run('product search matches case-insensitively by SKU, name and dimensions', async () => {
  const { items: skuMatches } = await search(fixture.product.sku.toLowerCase());
  assert.deepEqual(skuMatches.map(product => product.id), [id(fixture.product)]);

  for (const term of ['GẠCH BỘ SƯU TẬP', '745.5x315']) {
    const { items } = await search(term);
    assert.equal(items.length, 20);
    for (const product of items) {
      assert.match(product.sku, /^RR-LAZY-\d+$/);
      assert.equal(product.baseUnit, 'PIECE');
      assert.equal(product.units, undefined);
      assert.equal(product.priceUnits, undefined);
    }
  }
});

run('product search excludes inactive products and treats regex characters literally', async () => {
  for (const term of [inactiveProduct.sku, 'RR-LAZY-.*']) {
    const { items } = await search(term);
    assert.deepEqual(items, []);
  }
});

run('product detail returns current RR units for an active product and excludes inactive products', async () => {
  const selected = await get(`${productsPath}/${id(fixture.product)}`);
  assert.equal(selected.id, id(fixture.product));
  assert.equal(selected.wholeBaseUnits, true);
  assert.equal(selected.units[0].code, 'PIECE');
  assert.equal(selected.units[0].basePerUnit, '1');
  const carton = selected.units.find(unit => unit.code === 'BOX');
  assert.equal(carton?.basePerUnit, '6');
  assert.equal(carton?.isCarton, true);
  await get(`${productsPath}/${id(inactiveProduct)}`, fixture.worker, 404);
});

run('product search and detail require permission to create an RR', async () => {
  await search(fixture.product.sku, fixture.accountant, 403);
  await get(`${productsPath}/${id(fixture.product)}`, fixture.accountant, 403);
});

run('existing RR and PO options still provide product and price units', async () => {
  const createOptions = await get(`${optionsPath}?mode=CREATE`);
  const createProduct = createOptions.products.find(product => product.id === id(fixture.product));
  assert.equal(createProduct?.units.find(unit => unit.code === 'BOX')?.basePerUnit, '6');

  const filterOptions = await get(`${optionsPath}?mode=FILTER&includePriceUnits=true`, fixture.accountant);
  const filterProduct = filterOptions.products.find(product => product.id === id(fixture.product));
  assert.ok(filterProduct?.priceUnits.some(unit => unit.code === 'PIECE'));
});
