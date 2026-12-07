import mongoose from "mongoose";
import { connectDB } from "../config/db.js";

const TRANSACTION_UNSUPPORTED_MESSAGES = [
  "Transaction numbers are only allowed",
  "Transaction support is not available",
];

function isTransactionUnsupportedError(error) {
  const message = String(error?.message || "");
  return TRANSACTION_UNSUPPORTED_MESSAGES.some((part) => message.includes(part));
}

/**
 * Runs `work(session, { atomic })` inside a MongoDB transaction.
 *
 * The session is always started from `mongoose.connection` (the connection
 * every model is bound to), so it belongs to the same MongoClient as the
 * queries it is passed to.
 *
 * If the deployment does not support transactions (standalone mongod), the
 * work runs once more without a session and with `atomic: false`.
 */
export async function runInMongoTransaction(work) {
  await connectDB();
  const session = await mongoose.connection.startSession();
  let result = null;
  try {
    try {
      await session.withTransaction(async () => {
        result = await work(session, { atomic: true });
      });
    } catch (error) {
      if (!isTransactionUnsupportedError(error)) throw error;
      result = await work(null, { atomic: false });
    }
    return result;
  } finally {
    await session.endSession();
  }
}
