import mongoose from "mongoose";

// BetterAuth creates and owns this collection ("user"). It is our users collection:
// the extra fields below are registered with BetterAuth as additionalFields.
const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  emailVerified: { type: Boolean, default: false },
  image: { type: String, default: null },
  role: { type: String, enum: ["user", "operator", "admin"], default: "user" },
  phone: { type: String, default: null },
  district: { type: String, default: null },
  address: { type: String, default: null },
  farmName: { type: String, default: null },
  isVerified: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
}, { collection: "user", versionKey: false, autoIndex: false });

export const User = mongoose.model("User", userSchema);
