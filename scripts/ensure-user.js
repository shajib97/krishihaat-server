// Creates a demo account in BetterAuth's collections, or updates its profile
// fields if it already exists. Used by the seed.
import { hashPassword } from "better-auth/crypto";
import { ObjectId } from "mongodb";

export async function ensureUser(db, { email, name, role, password, isVerified = false, phone, district, address, farmName = null }) {
  const users = db.collection("user");
  const now = new Date();
  let user = await users.findOne({ email });
  if (!user) {
    const _id = new ObjectId();
    user = { _id, name, email, emailVerified: true, image: null, createdAt: now, updatedAt: now };
    await users.insertOne(user);
    await db.collection("account").insertOne({
      _id: new ObjectId(), accountId: _id.toString(), providerId: "credential", userId: _id,
      password: await hashPassword(password), createdAt: now, updatedAt: now,
    });
    console.log("Created user:", email);
  }
  await users.updateOne({ _id: user._id }, {
    $set: { name, role, isVerified, phone, district, address, farmName, emailVerified: true, updatedAt: now },
    $unset: { operatorVerified: "", requestedRole: "", accountType: "" },
  });
  return { ...user, name, email, role, isVerified, farmName, district, phone, address };
}
