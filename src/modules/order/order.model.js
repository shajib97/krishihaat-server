import mongoose from "mongoose";

export const orderStatuses = ["pending", "confirmed", "dispatched", "delivered", "failed", "cancelled"];
export const paymentStatuses = ["unpaid", "paid", "refund_pending"];

// The buyer's rating after delivery (optional feature). Kept on the order so
// KrishiHaat still uses exactly five collections.
const reviewSchema = new mongoose.Schema({
  rating: { type: Number, required: true, min: 1, max: 5 },
  comment: { type: String, required: true, maxlength: 500 },
  createdAt: { type: Date, default: Date.now },
}, { _id: false });

// A buyer's pre-order of N kg from one batch.
const orderSchema = new mongoose.Schema({
  batchId: { type: mongoose.Schema.Types.ObjectId, ref: "Batch", required: true },
  batchTitle: { type: String, required: true },
  cropName: { type: String, required: true },
  image: { type: String, default: "" },
  harvestDate: { type: Date, required: true },
  operatorEmail: { type: String, required: true, lowercase: true },
  farmName: { type: String, required: true },
  buyerName: { type: String, required: true },
  buyerEmail: { type: String, required: true, lowercase: true },
  buyerPhone: { type: String, required: true },
  deliveryAddress: { type: String, required: true },
  deliveryDistrict: { type: String, required: true },
  quantityKg: { type: Number, required: true, min: 1 },
  pricePerKg: { type: Number, required: true },
  deliveryCharge: { type: Number, required: true },
  // quantityKg × pricePerKg + deliveryCharge, calculated on the server.
  totalAmount: { type: Number, required: true },
  status: { type: String, enum: orderStatuses, default: "pending" },
  paymentStatus: { type: String, enum: paymentStatuses, default: "unpaid" },
  tranId: { type: String, required: true, unique: true },
  review: { type: reviewSchema, default: undefined },
}, { collection: "orders", timestamps: true, versionKey: false });

orderSchema.index({ buyerEmail: 1, createdAt: -1 });
orderSchema.index({ batchId: 1, status: 1 });
orderSchema.index({ operatorEmail: 1 });

export const Order = mongoose.model("Order", orderSchema);
