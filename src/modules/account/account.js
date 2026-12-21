import { ObjectId } from "mongodb";

export function databaseIds(id) {
  return ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id];
}

export const accountProjection = {
  name: 1,
  email: 1,
  emailVerified: 1,
  image: 1, phone: 1, district: 1, address: 1, farmName: 1,
  role: 1,
  operatorVerified: 1,
};

export function toAccountUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified === true,
    image: typeof user.image === "string" ? user.image : null,
    phone: typeof user.phone === "string" ? user.phone : null,
    district: typeof user.district === "string" ? user.district : null,
    address: typeof user.address === "string" ? user.address : null,
    farmName: user.role === "operator" && typeof user.farmName === "string" ? user.farmName : null,
    role: user.role,
    operatorVerified: user.operatorVerified === true,
  };
}

export function normalizeDisplayName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (!name || name.length > 100 || /[\x00-\x1f\x7f]/.test(name)) return null;
  return name;
}
