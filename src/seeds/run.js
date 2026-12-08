/**
 * CLI seed thủ công.
 *
 *   npm run seed                     # chỉ insert khi toàn bộ DB trống
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { runSeeds } from './index.js';

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set.');
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  console.info('Connected to MongoDB.');

  await runSeeds();
}

main()
  .catch((error) => {
    console.error('[Seed] Failed:', error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
