import { User } from "./user.model.js";
import { badRequest, notFound } from "../../utils/AppError.js";
import { district, escapeRegex, objectId, onlyFields, pagination, phone, text } from "../../utils/validate.js";

export function toAccount(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified === true,
    image: user.image || null,
    role: user.role,
    phone: user.phone || null,
    district: user.district || null,
    address: user.address || null,
    farmName: user.role === "operator" ? user.farmName || null : null,
    isVerified: user.role === "operator" ? user.isVerified === true : false,
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
  };
}

export function displayName(value) {
  return text(value, "Name", { max: 100 });
}

// Profile photos: an https image-host URL (ImgBB, Google) or a small uploaded data URL.
export function profileImage(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 70000) throw badRequest("Choose a profile photo smaller than 50 KB.");
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch { /* invalid */ }
  throw badRequest("Use an https image URL or upload a JPEG, PNG or WebP photo.");
}

export async function getAccountByEmail(email) {
  const user = await User.findOne({ email }).lean();
  if (!user) throw notFound("Account not found");
  return toAccount(user);
}

export async function updateProfile(email, body) {
  const current = await User.findOne({ email }).lean();
  if (!current) throw notFound("Account not found");
  const allowed = ["name", "image", "phone", "district", "address", ...(current.role === "operator" ? ["farmName"] : [])];
  onlyFields(body, allowed);
  if (!Object.keys(body).length) throw badRequest("Nothing to update.");

  const set = { updatedAt: new Date() };
  if ("name" in body) set.name = displayName(body.name);
  if ("image" in body) set.image = profileImage(body.image);
  if ("phone" in body) set.phone = phone(body.phone, { required: false }) ?? null;
  if ("district" in body) set.district = district(body.district, "District", { required: false }) ?? null;
  if ("address" in body) set.address = text(body.address, "Address", { max: 500, required: false }) ?? null;
  if ("farmName" in body) set.farmName = text(body.farmName, "Farm name", { max: 160 });

  const user = await User.findOneAndUpdate({ email }, { $set: set }, { returnDocument: "after", lean: true });
  return toAccount(user);
}

export async function listUsers(query) {
  const filter = {};
  if (["user", "operator", "admin"].includes(query.role)) filter.role = query.role;
  if (query.verified === "true" || query.verified === "false") filter.isVerified = query.verified === "true";
  if (typeof query.search === "string" && query.search.trim()) {
    const pattern = new RegExp(escapeRegex(query.search.trim().slice(0, 100)), "i");
    filter.$or = [{ name: pattern }, { email: pattern }, { farmName: pattern }];
  }
  const { page, limit, skip } = pagination(query, 10);
  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);
  return { users: users.map(toAccount), total, page, totalPages: Math.ceil(total / limit) };
}

export async function setOperatorVerification(id, body) {
  onlyFields(body, ["isVerified"]);
  if (typeof body.isVerified !== "boolean") throw badRequest("isVerified must be true or false.");
  const user = await User.findOneAndUpdate(
    { _id: objectId(id, "user ID"), role: "operator" },
    { $set: { isVerified: body.isVerified, updatedAt: new Date() } },
    { returnDocument: "after", lean: true },
  );
  if (!user) throw notFound("Operator not found");
  return toAccount(user);
}
