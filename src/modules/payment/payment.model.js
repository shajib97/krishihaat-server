import mongoose from "mongoose";

export const paymentRecordStatuses = ["VALID", "FAILED", "CANCELLED"];

// Every SSLCommerz transaction record: valid, failed or cancelled.
const paymentSchema = new mongoose.Schema({
  orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
  batchId: { type: mongoose.Schema.Types.ObjectId, ref: "Batch", required: true },
  tranId: { type: String, required: true },
  valId: { type: String },
  amount: { type: Number, required: true },
  currency: { type: String, enum: ["BDT"], default: "BDT" },
  status: { type: String, enum: paymentRecordStatuses, required: true },
  cardType: { type: String, default: "" },
  buyerEmail: { type: String, required: true, lowercase: true },
  operatorEmail: { type: String, required: true, lowercase: true },
  cropName: { type: String, required: true },
}, { collection: "payments", timestamps: true, versionKey: false });

// One VALID record per transaction, even if the success redirect and IPN race.
paymentSchema.index({ tranId: 1 }, { unique: true, partialFilterExpression: { status: "VALID" } });
paymentSchema.index({ buyerEmail: 1, createdAt: -1 });
paymentSchema.index({ operatorEmail: 1, status: 1 });

export const Payment = mongoose.model("Payment", paymentSchema);
