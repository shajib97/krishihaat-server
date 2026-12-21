import { COLLECTIONS } from "../../config/domain-models.js";

export const RESERVATION_MINUTES = 15;

export function orderTransaction(db, callback) {
  return db.client.withSession((session) => session.withTransaction(
    () => callback(session),
    { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, readPreference: "primary" },
  ));
}

export function nextOrderTimestamp(record) {
  return new Date(Math.max(Date.now(), record.updatedAt.getTime() + 1));
}

export async function releaseReservation(db, order, session, status) {
  const batches = db.collection(COLLECTIONS.batches);
  const orders = db.collection(COLLECTIONS.orders);
  const batch = await batches.findOne({ _id: order.batchId }, { session });
  if (!batch || order.quantityGrams > batch.totalQuantityGrams - batch.availableQuantityGrams) {
    throw new Error("Order has inconsistent reserved inventory.");
  }

  // Both transitions share the same transaction and reservation guard.
  const released = await batches.updateOne({ _id: batch._id }, {
    $inc: { availableQuantityGrams: order.quantityGrams }, $set: { updatedAt: nextOrderTimestamp(batch) },
  }, { session });
  const updated = await orders.updateOne({ _id: order._id, status: "pending_payment" }, {
    $set: { status, updatedAt: nextOrderTimestamp(order) },
  }, { session });
  if (released.matchedCount !== 1 || updated.matchedCount !== 1) {
    throw new Error("Reservation changed while releasing inventory.");
  }
}

async function expireOrder(db, id, now) {
  return orderTransaction(db, async (session) => {
    const order = await db.collection(COLLECTIONS.orders).findOne(
      { _id: id, status: "pending_payment", expiresAt: { $lte: now } }, { session });
    if (!order) return false;
    await releaseReservation(db, order, session, "expired");
    return true;
  });
}
export async function expirePendingReservations(db, { now = new Date(), batchId, buyerId, orderId, orderNumber, limit = 50 } = {}) {
  const filter = {
    status: "pending_payment", expiresAt: { $lte: now },
    ...(batchId ? { batchId } : {}), ...(buyerId ? { buyerId } : {}),
    ...(orderId ? { _id: orderId } : {}), ...(orderNumber ? { orderNumber } : {}),
  };
  const expired = await db.collection(COLLECTIONS.orders)
    .find(filter, { projection: { _id: 1 } })
    .sort({ expiresAt: 1, _id: 1 }).limit(limit).toArray();

  let released = 0;
  let failed = 0;
  for (const order of expired) {
    try {
      if (await expireOrder(db, order._id, now)) released++;
    } catch (error) {
      failed++;
      // Do not disclose contact information, connection strings or order data.
      console.error("Could not release an expired reservation:", error.name);
    }
  }
  return { released, failed };
}

export function startReservationExpiry(db) {
  let running = null;
  function sweep() {
    if (running) return;
    running = expirePendingReservations(db, { limit: 100 })
      .catch((error) => console.error("Reservation expiry sweep failed:", error.name))
      .finally(() => { running = null; });
  }
  sweep();
  const timer = setInterval(sweep, 30000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
