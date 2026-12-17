import 'dotenv/config';
import mongoose from 'mongoose';
import { AuditLog, Category, Conversion, InventoryBalance, Product, ProductBatch } from '../src/models/runtime.js';
import { createProductSchema } from '../src/modules/products/product.validation.js';
import { createLotSchema } from '../src/modules/lots/lot.validation.js';
import { persistProductAttributes } from '../src/modules/products/product-catalog.js';
import { auditEvent } from '../src/shared/utils/audit.js';
import { AREA_REFERENCE, areaFactorFor } from '../src/shared/utils/conversions.js';
import { AREA_UNITS, findUnit, UNIT } from '../src/shared/utils/units.js';

const SEED_NAME = 'Dữ liệu demo Viglacera 30 mẫu';
const LOT_NOTE = 'Dữ liệu demo, chưa đối chiếu tem thùng. Kích thước ngoài của thùng là giá trị ước tính.';
const IMAGE_ROOT = 'https://viglacerats.com/wp-content/uploads/';
const LISTING_URL = 'https://viglacerats.com/danh-muc/gach-viglacera/';
const FLOOR = 'Gạch lát nền';
const WALL = 'Gạch ốp tường';
const OUTDOOR = 'Gạch sân vườn';
const MATT = 'Matt';
const POLISHED = 'Bóng';

const groups = [
  {
    size: [800, 800, 10], kg: '15.2', pieces: 3, carton: [805, 805, 36],
    date: '2026-11-19', material: 'Porcelain', category: FLOOR, surface: POLISHED,
    rows: [
      { sku: 'CL-GP801', color: 'Vàng kem', pattern: 'vân đá', image: '2026/04/clgp801.jpg' },
      { sku: 'CL-GP802', color: 'Ghi', pattern: 'vân đá', image: '2026/04/clgp802.jpg' },
      { sku: 'CL-GP806', color: 'Xám', pattern: 'vân đá', image: '2026/04/clgp806.jpg', kg: '15',
        note: 'Khối lượng bình quân tính từ 45 kg/thùng và 3 viên/thùng.' },
      { sku: 'CL-GP808', color: 'Be', pattern: 'vân đá', image: '2026/04/clgp808.jpg' },
      { sku: 'CL-GP809', color: 'Xám sáng', pattern: 'vân đá', image: '2026/04/clgp809.jpg' },
      { sku: 'CL11-GP8801', color: 'Xám', pattern: 'vân đá', image: '2026/04/cl11gp8801.jpg' },
      { sku: 'NY4-GM8801', color: 'Ghi', surface: MATT,
        image: 'https://viglaceratiles.vn/pictures/files/3-sanpham/gachoplat/bstunitedtiles/newyork/ny4/ny4-gm8801-a.jpg' },
      { sku: 'SH8-GM8801', color: 'Ghi sáng', pattern: 'vân đá', surface: MATT, image: '2026/04/sh8gm8801.jpg' },
      { sku: 'SH8-GM8802', color: 'Kem', pattern: 'vân đá', surface: MATT, image: '2026/04/sh8gm8802.jpg' },
      { sku: 'CL8-GM8802', color: 'Ghi', pattern: 'vân đá', surface: MATT, image: '2026/04/cl8gm8802.jpg' },
    ],
  },
  {
    size: [600, 300, 9], kg: '3.8', pieces: 8, carton: [605, 305, 78],
    date: '2026-11-23', material: 'Porcelain', category: WALL, surface: MATT,
    rows: [
      { sku: 'AZ1-GM3601', color: 'Ghi xám', pattern: 'vân xi măng', image: '2026/04/az1gm3601.jpg' },
      { sku: 'AZ1-GM3602', color: 'Ghi xám', pattern: 'vân xi măng', image: '2026/04/az1gm3602.jpg' },
      { sku: 'AZ1-GM3603', color: 'Xám', pattern: 'vân xi măng', image: '2026/04/az1gm3603.jpg',
        note: 'Dùng quy cách 8 viên/thùng theo Viglacera Tiles. Có nơi công bố 6 viên/thùng.' },
      { sku: 'NY9-GM3601', color: 'Kem', pattern: 'vân đá', image: '2026/04/ny9-gm3601.jpg' },
      { sku: 'NY9-GM3602', color: 'Ghi trung tính', pattern: 'vân đá', image: '2026/04/ny9-gm3602.jpg' },
      { sku: 'NY9-GM3603', color: 'Xám trung tính', pattern: 'vân đá', image: '2026/04/ny9-gm3603.jpg' },
      { sku: 'AZ5-GM3604', color: 'Nâu ấm', pattern: 'vân đá',
        image: 'https://nganphat.com.vn/wp-content/uploads/2025/10/gach-arizona-viglacera-30x60-az5-gm3604-men-matt-4.jpg',
        note: 'Dùng quy cách 8 viên/thùng theo Tiến Đạt. Có nơi công bố 6 viên/thùng.' },
      { sku: 'AZ8-GM3603', color: 'Ghi xám', pattern: 'vân đá', image: '2026/04/az8gm3603.jpg' },
    ],
  },
  {
    size: [600, 600, 9], kg: '7.2', pieces: 4, carton: [605, 605, 42],
    date: '2026-11-26', material: 'Bán sứ', category: OUTDOOR, surface: MATT,
    rows: [
      { sku: 'BS610', color: 'Đa sắc', pattern: 'vân đá giả cổ',
        image: 'https://viglacerahanoi.vn/wp-content/uploads/2024/07/gach-lat-san-vuon-viglacera-bs610.jpg' },
      { sku: 'BS612', color: 'Đa sắc', pattern: 'giả cổ', image: '2026/03/bs612.jpg' },
      { sku: 'BS613', color: 'Ghi xám', pattern: 'giả đá',
        image: 'https://viglacerahanoi.vn/wp-content/uploads/2024/07/gach-lat-san-vuon-viglacera-bs613.jpg' },
      { sku: 'BS614', color: 'Xám trung tính', pattern: 'giả đá', image: '2026/03/bs614.jpg' },
      { sku: 'BS616', color: 'Xám', pattern: 'vân đá', category: FLOOR, image: '2026/03/bs616.jpg' },
      { sku: 'BS617', color: 'Ghi xám', pattern: 'vân đá', category: FLOOR, image: '2026/03/bs617.jpg' },
    ],
  },
  {
    size: [300, 300, 8], kg: '1.545', pieces: 11, carton: [305, 305, 94],
    date: '2026-12-02', material: 'Ceramic', category: FLOOR, surface: MATT,
    rows: [
      { sku: 'UZCM3302', color: 'Xám', image: '2025/08/uzcm3302.jpg', kg: '1.545',
        note: 'Khối lượng bình quân tính từ 17 kg/thùng và 11 viên/thùng.' },
      { sku: 'UZCM3304', color: 'Xám', image: '2025/08/uzcm3304.jpg', kg: '1.545',
        note: 'Khối lượng bình quân tính từ 17 kg/thùng và 11 viên/thùng.' },
      { sku: 'SGM319', color: 'Xám', pattern: 'họa tiết sỏi', image: '2025/04/sgm319.jpg' },
      { sku: 'SGM320', color: 'Xám trung tính', pattern: 'họa tiết hạt', image: '2025/04/sgm320_ok-1.jpg', kg: '1.545',
        note: 'Khối lượng bình quân tính từ 17 kg/thùng và 11 viên/thùng.' },
    ],
  },
  {
    size: [1200, 600, 9.5], kg: '17.5', pieces: 2, carton: [1205, 605, 25],
    date: '2026-12-04', material: 'Porcelain', category: FLOOR, surface: MATT,
    rows: [
      { sku: 'AZ1-GM61202', color: 'Xám xi măng', image: '2026/04/az1gm61202.jpg', kg: '16',
        note: 'Dùng quy cách 2 viên/thùng và 32 kg/thùng theo Cường Quốc. Trang Viglacera Tiles ghi 6 viên/thùng.' },
      { sku: 'NY25-GP61224', color: 'Ghi sáng', surface: POLISHED, image: '2025/12/ny25gp61224.jpg',
        note: 'Màu ghi sáng và quy cách 2 viên/thùng là dữ liệu điền thử.' },
    ],
  },
];

function buildRows() {
  let number = 0;
  return groups.flatMap(group => group.rows.map(item => {
    number += 1;
    const sequence = String(number).padStart(2, '0');
    const [lengthMm, widthMm, heightMm] = group.size.map(String);
    const [cartonLengthMm, cartonWidthMm, cartonHeightMm] = group.carton.map(String);
    const categoryName = item.category ?? group.category;
    const dimensionName = [group.size[1], group.size[0]]
      .map(mm => mm / 10).join('×');
    const use = group.category === WALL && item.sku !== 'AZ1-GM3603' ? 'Gạch ốp lát' : categoryName;
    const description = [
      SEED_NAME + '.',
      item.pattern && 'Mẫu ' + item.pattern + '.',
      item.kg ? 'Độ dày dùng để demo.' : 'Độ dày và khối lượng mỗi viên là giá trị ước tính.',
      item.note,
      'Danh mục tham khảo ' + LISTING_URL,
    ].filter(Boolean).join(' ');
    const product = createProductSchema.parse({
      body: {
        sku: item.sku, name: use + ' Viglacera ' + item.sku + ' ' + dimensionName + ' cm',
        manufacturerCode: 'Viglacera', categoryName, origin: 'Việt Nam',
        color: item.color, material: group.material, surface: item.surface ?? group.surface,
        baseUnit: UNIT.PIECE, lengthMm, widthMm, heightMm, unitWeightKg: item.kg ?? group.kg,
        description, imageUrls: [new URL(item.image, IMAGE_ROOT).href],
      },
      query: {}, params: {},
    }).body;
    const lot = {
      manufacturerLot: 'DEMO-VGC-' + group.date.replaceAll('-', '').slice(2) + '-' + sequence,
      identificationStatus: 'UNKNOWN', tone: number % 2 === 0 ? 'T02' : 'T01',
      manufacturedOn: group.date, notes: LOT_NOTE, piecesPerCarton: group.pieces,
      cartonLengthMm, cartonWidthMm, cartonHeightMm,
    };
    return { product, lot };
  }));
}

const [mode, target] = process.argv.slice(2);
const uri = process.env.MONGODB_URI;

async function makePlan(rows, session = null) {
  const categoryNames = [...new Set(rows.map(row => row.product.categoryName))];
  const categories = await Category.find({ name: { $in: categoryNames }, isActive: true })
    .select('name').session(session).lean();
  const ids = new Map(categories.map(row => [row.name, row._id]));
  if (ids.size !== categoryNames.length || ids.size !== categories.length) {
    throw new Error('Công dụng trên cơ sở dữ liệu bị thiếu hoặc trùng.');
  }
  const existing = await Product.find({ sku: { $in: rows.map(row => row.product.sku) } })
    .collation({ locale: 'vi', strength: 2 }).session(session).lean();
  const bySku = new Map(existing.map(row => [row.sku.toLocaleUpperCase('vi'), row]));
  if (bySku.size !== existing.length) throw new Error('Có SKU trùng trong danh mục đích.');
  const plan = rows.map(row => ({
    ...row,
    categoryId: ids.get(row.product.categoryName),
    existing: bySku.get(row.product.sku),
  }));
  const conflict = plan.find(({ existing: product }) =>
    product && (product.manufacturerCode !== 'Viglacera' || !product.description?.startsWith(SEED_NAME + '.')));
  if (conflict) throw new Error('SKU đã thuộc bản ghi khác: ' + conflict.product.sku);
  return plan;
}

async function seed(rows) {
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const plan = await makePlan(rows, session);
      const pending = plan.filter(row => !row.existing);
      if (!pending.length) return 0;
      const products = [];
      const lots = [];
      const conversions = [];
      const attributes = {};
      const validFrom = new Date();
      for (const row of pending) {
        const { categoryName, conversions: declaredConversions, stockThresholds, ...fields } = row.product;
        const product = new Product({ ...fields, categoryId: row.categoryId, isActive: true });
        const lotBody = createLotSchema.parse({
          body: { ...row.lot, productId: String(product._id) }, query: {}, params: {},
        }).body;
        products.push(product);
        lots.push(new ProductBatch(lotBody));
        const scope = { productId: product._id, validFrom, version: 1 };
        const reference = row.product.sku === 'NY25-GP61224'
          ? 'Quy cách demo, chờ đối chiếu tem thùng'
          : 'Quy cách theo danh mục, chờ đối chiếu tem từng lô';
        conversions.push(new Conversion({
          ...scope, uomId: UNIT.CARTON, basePerUnit: String(row.lot.piecesPerCarton),
          verificationReference: reference,
        }));
        for (const uom of AREA_UNITS) {
          const factor = areaFactorFor(uom, product, findUnit(product.baseUnit));
          conversions.push(new Conversion({
            ...scope, uomId: uom.code, basePerUnit: factor.toFixed(), verificationReference: AREA_REFERENCE,
          }));
        }
        for (const field of ['manufacturerCode', 'origin', 'material', 'surface']) {
          (attributes[field] ??= new Set()).add(product[field]);
        }
      }
      // Persist each catalogue value once, with a system actor.
      for (const [field, values] of Object.entries(attributes)) {
        for (const value of values) {
          await persistProductAttributes({ [field]: value }, null, { _id: null }, session);
        }
      }
      await Product.insertMany(products, { session });
      await ProductBatch.insertMany(lots, { session });
      await Conversion.insertMany(conversions, { session });
      const audit = (items, action, entityType) => items.map(row =>
        auditEvent({ action, entityType, entityId: row._id, details: SEED_NAME }),
      );
      await AuditLog.insertMany([
        ...audit(products, 'CREATE_PRODUCT', 'products'),
        ...audit(lots, 'CREATE_PRODUCT_BATCH', 'product_batches'),
        ...audit(conversions, 'CREATE_PRODUCT_CONVERSION', 'conversions'),
      ], { session });
      return products.length;
    });
  } finally {
    await session.endSession();
  }
}

async function verify(rows) {
  const plan = await makePlan(rows);
  if (plan.some(row => !row.existing)) throw new Error('Còn SKU chưa có sau khi chạy seed.');
  const productIds = plan.map(row => row.existing._id);
  const [lots, conversions, inventoryBalances] = await Promise.all([
    ProductBatch.find({ productId: { $in: productIds }, manufacturerLot: { $in: rows.map(row => row.lot.manufacturerLot) } }).lean(),
    Conversion.find({ productId: { $in: productIds }, productBatchId: null, version: 1 }).lean(),
    InventoryBalance.countDocuments({ productId: { $in: productIds } }),
  ]);
  const lotsById = new Map(lots.map(lot => [String(lot.productId) + ':' + lot.manufacturerLot, lot]));
  const conversionsById = new Map(conversions.map(row => [String(row.productId) + ':' + row.uomId, row]));
  for (const row of plan) {
    const id = String(row.existing._id);
    const lot = lotsById.get(id + ':' + row.lot.manufacturerLot);
    const carton = conversionsById.get(id + ':' + UNIT.CARTON);
    const area = conversionsById.get(id + ':' + UNIT.AREA);
    if (!row.existing.imageUrls?.includes(row.product.imageUrls[0]) ||
        lot?.identificationStatus !== 'UNKNOWN' || lot.piecesPerCarton !== row.lot.piecesPerCarton ||
        String(carton?.basePerUnit) !== String(row.lot.piecesPerCarton) || !area) {
      throw new Error('Kết quả đối chiếu khác bản seed cho SKU ' + row.product.sku);
    }
  }
  return { products: plan.length, imageUrls: plan.length, demoLots: plan.length, conversions: conversionsById.size, inventoryBalances };
}

try {
  if (process.argv.length !== 4 || !['--dry-run', '--apply'].includes(mode) || !target || !uri) {
    throw new Error('Cách chạy: node scripts/seed-viglacera-catalogue.mjs --dry-run|--apply <database>. Cần có MONGODB_URI.');
  }
  if (decodeURIComponent(new URL(uri).pathname.slice(1)) !== target) {
    throw new Error('Tên database được chỉ định khác với MONGODB_URI.');
  }
  const rows = buildRows();
  if (rows.length !== 30 || new Set(rows.map(row => row.product.sku)).size !== 30) {
    throw new Error('Seed phải có đúng 30 SKU khác nhau.');
  }
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
  if (mongoose.connection.name !== target) throw new Error('Kết nối sai database đích.');
  if (mode === '--dry-run') {
    const plan = await makePlan(rows);
    const existing = plan.filter(row => row.existing).length;
    console.log(JSON.stringify({ database: target, mode, productsToCreate: plan.length - existing, existing }, null, 2));
  } else {
    const created = await seed(rows);
    console.log(JSON.stringify({ database: target, created, ...await verify(rows) }, null, 2));
  }
} catch (error) {
  const message = uri ? error.message.replaceAll(uri, '[MONGODB_URI]') : error.message;
  console.error(message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
