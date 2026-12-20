import { ObjectId } from "mongodb";

export function databaseIds(id) {
  return ObjectId.isValid(id) ? [id, new ObjectId(id)] : [id];
}

export const accountProjection = {
  name: 1,
  email: 1,
  emailVerified: 1,
  role: 1,
  operatorVerified: 1,
};

export function toAccountUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified === true,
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
