/**
 * CLI seed thủ công.
 *
 *   npm run seed                     # chỉ insert khi toàn bộ DB trống
 *   npm run seed -- --sync-permissions   # DB có dữ liệu: chỉ cập nhật quyền role đã có
 *   npm run seed:purchase-flow-permissions [-- --dry-run]   # quyền đổi luồng mua hàng 07/12/2026
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { runSeeds, grantPurchaseReadPermissions } from './index.js';
import { grantGoodsIssueUpdatePermission } from './goods-issue-permissions.js';
import { syncPurchaseFlowPermissions } from './purchase-flow-permissions.js';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set.');
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  console.info('Connected to MongoDB.');

  if (process.argv.includes('--goods-issue-update-only')) {
    console.info(await grantGoodsIssueUpdatePermission());
    return;
  }

  if (process.argv.includes('--purchase-flow-only')) {
    console.info(await syncPurchaseFlowPermissions({ dryRun: process.argv.includes('--dry-run') }));
    return;
  }

  if (process.argv.includes('--purchase-read-only')) {
    await grantPurchaseReadPermissions();
    return;
  }

  const syncRolePermissions =
    process.argv.includes('--sync-permissions') || process.env.SEED_SYNC_ROLE_PERMISSIONS === 'true';

  await runSeeds({ syncRolePermissions });
}

main()
  .catch((error) => {
    console.error('[Seed] Failed:', error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
