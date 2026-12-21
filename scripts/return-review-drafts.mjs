import mongoose from 'mongoose';
import { LOCAL_DEMO_URI, requireLoopbackMongoUri } from '../src/config/local-mongo.js';

const uri = process.env.MONGODB_URI || LOCAL_DEMO_URI;
requireLoopbackMongoUri(uri);
const client = new mongoose.mongo.MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
try {
  await client.connect();
  for (const name of ['customer_returns', 'supplier_returns']) {
    const requests = client.db().collection(name);
    const filter = { workflowStatus: 'REVISION_REQUIRED' };
    const found = await requests.countDocuments(filter);
    const result = found && process.argv.includes('--apply')
      ? await requests.updateMany(filter, {
        $set: { workflowStatus: 'DRAFT', 'header.wasSubmitted': true, updatedAt: new Date() },
        $inc: { version: 1 },
      })
      : null;
    console.log(name, { found, modified: result?.modifiedCount ?? 0 });
  }
} finally {
  await client.close();
}
