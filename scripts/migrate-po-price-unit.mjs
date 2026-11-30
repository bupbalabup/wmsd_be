import 'dotenv/config';
import mongoose from 'mongoose';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { isLoopbackMongoUri } from '../src/config/local-mongo.js';
import { Product, PurchaseOrder, PurchaseReceipt, Uom } from '../src/models/runtime.js';
import { reconcilePurchasing } from '../src/modules/po-receiving/purchase-reconciliation.js';
import { planPoPriceUnits, writePoPriceUnits } from '../src/migrations/po-price-unit.js';
import { transactionOptions } from '../src/shared/utils/persistence.js';

const { EJSON } = mongoose.mongo.BSON;
const models = { Product, PurchaseOrder, PurchaseReceipt, Uom };

function parseArgs(args) {
  const options = { mode: 'DRY_RUN', allowRemote: false };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--allow-remote' && !options.allowRemote) options.allowRemote = true;
    else if (arg === '--apply' && options.mode === 'DRY_RUN') options.mode = 'APPLY';
    else if (arg === '--rollback' && options.mode === 'DRY_RUN' && args[0] && !args[0].startsWith('--')) {
      options.mode = 'ROLLBACK';
      options.file = args.shift();
    } else throw new Error('Invalid or duplicate migration argument');
  }
  return options;
}

async function saveReport(path, report) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, EJSON.stringify(report, null, 2), { flush: true });
  await rename(temporary, path);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  const loopback = isLoopbackMongoUri(uri);
  if (options.mode !== 'DRY_RUN' && !loopback && !options.allowRemote) {
    throw new Error('Remote write requires --allow-remote');
  }
  const cluster = new URL(uri).host;
  await mongoose.connect(uri, { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 15000 });
  const database = mongoose.connection.name;
  const directory = resolve('db-backups');
  await mkdir(directory, { recursive: true });
  const runId = randomUUID();
  const path = resolve(directory, `po-price-unit-${database}-${runId}.json`);
  const report = { runId, database, cluster, loopback, mode: options.mode, startedAt: new Date() };
  try {
    if (options.mode === 'DRY_RUN') {
      Object.assign(report, await planPoPriceUnits(models), { state: 'READ_ONLY' });
      await saveReport(path, report);
    } else {
      let pendingPath;
      const session = await mongoose.startSession();
      try {
        if (options.mode === 'ROLLBACK') {
          const source = EJSON.parse(await readFile(options.file, 'utf8'));
          if (source.mode !== 'APPLY' || !['COMMITTED', 'PENDING_COMMIT'].includes(source.state) ||
              source.database !== database || source.cluster !== cluster || !Array.isArray(source.updates)) {
            throw new Error('Rollback requires a matching apply report');
          }
          report.updates = source.updates;
          report.sourceRunId = source.runId;
        }
        await session.withTransaction(async () => {
          if (options.mode === 'APPLY') {
            Object.assign(report, await planPoPriceUnits(models, session));
            if (report.blockers.length) {
              report.state = 'BLOCKED';
              await saveReport(path, report);
              throw new Error(`Migration blocked by ${report.blockers.length} findings. Report: ${path}`);
            }
          }
          const before = await reconcilePurchasing(session);
          await writePoPriceUnits(PurchaseOrder, report.updates, { session, rollback: options.mode === 'ROLLBACK' });
          if (options.mode === 'APPLY') {
            const afterPlan = await planPoPriceUnits(models, session);
            if (afterPlan.updates.length || afterPlan.blockers.length) throw new Error('Pricing coverage verification failed');
          }
          const after = await reconcilePurchasing(session);
          const originalIssues = new Set(before.issues.map(issue => JSON.stringify(issue)));
          if (after.issues.some(issue => !originalIssues.has(JSON.stringify(issue)))) {
            throw new Error('Purchase reconciliation introduced new issues');
          }
          report.reconciliation = { before: before.issues.length, after: after.issues.length };
          report.state = 'PENDING_COMMIT';
          pendingPath = resolve(directory, `po-price-unit-${database}-${runId}-${randomUUID()}.pending.json`);
          await saveReport(pendingPath, report);
        }, transactionOptions);
        report.state = 'COMMITTED';
        await saveReport(path, report);
        if (pendingPath) await unlink(pendingPath).catch(() => {});
      } catch (error) {
        if (pendingPath) console.error(`Check the database against the pending report before retrying: ${pendingPath}`);
        throw error;
      } finally {
        await session.endSession();
      }
    }
    console.log(JSON.stringify({ mode: report.mode, targetDatabase: database, loopback, state: report.state,
      scannedOrders: report.scannedOrders, scannedReceipts: report.scannedReceipts, byStatus: report.byStatus,
      groups: report.groups, plannedOrders: report.updates?.length, blockers: report.blockers?.length,
      receiptDifferences: report.differences?.length, report: path }, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error('PO price unit migration failed:', error.message);
  process.exitCode = 1;
});
