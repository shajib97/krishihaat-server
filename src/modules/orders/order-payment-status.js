import { COLLECTIONS } from "../../config/domain-models.js";

export async function orderPaymentStatuses(db, records) {
  if (!records.length) return new Map();
  const ids = records.map((order) => order._id);
  const [payments, refunds] = await Promise.all([
    db
      .collection(COLLECTIONS.payments)
      .find(
        { orderId: { $in: ids } },
        {
          projection: { orderId: 1, status: 1 },
        },
      )
      .toArray(),
    db
      .collection(COLLECTIONS.refunds)
      .find(
        { orderId: { $in: ids } },
        {
          projection: { orderId: 1, status: 1 },
        },
      )
      .toArray(),
  ]);
  const statuses = new Map();
  for (const payment of payments) {
    const key = payment.orderId.toString();
    if (payment.status === "succeeded") statuses.set(key, "paid");
    else if (!statuses.has(key)) statuses.set(key, "unpaid");
  }
  for (const refund of refunds) {
    const key = refund.orderId.toString();
    statuses.set(
      key,
      refund.status === "succeeded" ? "refunded" : "refund_pending",
    );
  }
  return statuses;
}
