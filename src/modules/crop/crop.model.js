import mongoose from "mongoose";
import { cropCategories } from "../../utils/districts.js";

// Master list of crops that batches are created from.
const cropSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true, maxlength: 120 },
  category: { type: String, required: true, enum: cropCategories },
  image: { type: String, default: "" },
  season: { type: String, default: "", maxlength: 120 },
  description: { type: String, default: "", maxlength: 1000 },
  isActive: { type: Boolean, default: true },
}, { collection: "crops", timestamps: true, versionKey: false });

export const Crop = mongoose.model("Crop", cropSchema);
