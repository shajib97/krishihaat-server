import mongoose from "mongoose";
import { cropCategories } from "../../utils/districts.js";

export const batchStatuses = ["open", "dispatched", "delivered", "cancelled"];

// One upcoming harvest of one crop, offered in kg by a verified operator.
const batchSchema = new mongoose.Schema({
  cropId: { type: mongoose.Schema.Types.ObjectId, ref: "Crop", required: true },
  cropName: { type: String, required: true },
  category: { type: String, required: true, enum: cropCategories },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  description: { type: String, required: true, maxlength: 2000 },
  image: { type: String, default: "" },
  district: { type: String, required: true },
  harvestDate: { type: Date, required: true },
  totalKg: { type: Number, required: true, min: 1 },
  // Starts equal to totalKg and only goes down after a validated payment.
  availableKg: { type: Number, required: true, min: 0 },
  pricePerKg: { type: Number, required: true, min: 0.01 },
  minOrderKg: { type: Number, required: true, min: 1 },
  deliveryCharge: { type: Number, required: true, min: 0 },
  status: { type: String, enum: batchStatuses, default: "open" },
  operatorName: { type: String, required: true },
  operatorEmail: { type: String, required: true, lowercase: true },
  farmName: { type: String, required: true },
}, { collection: "batches", timestamps: true, versionKey: false });

batchSchema.index({ status: 1, createdAt: -1 });
batchSchema.index({ operatorEmail: 1, createdAt: -1 });
batchSchema.index({ cropId: 1 });

export const Batch = mongoose.model("Batch", batchSchema);
