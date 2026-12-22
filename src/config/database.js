import mongoose from "mongoose";
import { setTimeout as delay } from "node:timers/promises";

export async function connectDatabase(uri = process.env.MONGODB_URI_LOCAL?.trim() || process.env.MONGODB_URI?.trim()) {
  if (!uri) {
    throw new Error("Set MONGODB_URI_LOCAL or MONGODB_URI before starting the API server.");
  }

  const atlas = uri.startsWith("mongodb+srv://");
  const options = atlas
    ? { serverSelectionTimeoutMS: 30000, connectTimeoutMS: 10000 }
    : { serverSelectionTimeoutMS: 5000 };
  const retryInDev = atlas && process.env.npm_lifecycle_event === "dev" && process.env.NODE_ENV !== "production";
  for (;;) {
    try {
      await mongoose.connect(uri, options);
      console.info("Connected to MongoDB.");
      return;
    } catch (error) {
      const servers = [...(error.reason?.servers?.values() ?? [])];
      const timedOut = servers.length > 0 && servers.every(server => server.error?.name === "MongoNetworkTimeoutError");
      if (!retryInDev || !timedOut) throw error;
      console.warn("MongoDB Atlas connection timed out. Check network access to port 27017 and Atlas IP access. Retrying in 10s.");
      await delay(10000);
    }
  }
}
