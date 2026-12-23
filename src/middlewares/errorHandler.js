import mongoose from "mongoose";
import { AppError } from "../utils/AppError.js";

export function notFoundHandler(_req, res) {
  res.status(404).json({ success: false, message: "Route not found" });
}

// Express 5 forwards rejected async handlers here.
export function errorHandler(error, _req, res, _next) {
  if (error instanceof AppError) return res.status(error.status).json({ success: false, message: error.message });
  if (error instanceof mongoose.Error.ValidationError) {
    const first = Object.values(error.errors)[0];
    return res.status(400).json({ success: false, message: first?.message || "Invalid data." });
  }
  if (error instanceof mongoose.Error.CastError) return res.status(400).json({ success: false, message: "Invalid " + error.path + "." });
  if (error?.code === 11000) return res.status(409).json({ success: false, message: "A record with these details already exists." });
  if (error?.type === "entity.parse.failed") return res.status(400).json({ success: false, message: "Invalid JSON body." });
  console.error("API request failed:", error?.name, error?.message);
  return res.status(500).json({ success: false, message: "Something went wrong" });
}
