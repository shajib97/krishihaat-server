import { COLLECTIONS } from "../../config/domain-models.js";

export async function requestPaymentRefund(db, payment, reason, session) {
  const now = new Date();
  const reference = "KH-RF-" + payment._id.toHexString();
  await db.collection(COLLECTIONS.refunds).updateOne({ reference }, { $setOnInsert: {
    orderId: payment.orderId, paymentId: payment._id, reference,
    amountMinor: payment.amountMinor, currency: payment.currency,
    status: "requested", reason, createdAt: now, updatedAt: now,
  } }, { upsert: true, session });
}
