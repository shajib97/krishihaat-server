import { User } from "../modules/user/user.model.js";

function forbidden(res, message) {
  return res.status(403).json({ success: false, message });
}

// Each role middleware runs after verifyToken. It loads the user by the email
// from the token (never from the URL or body) and checks the role.
function requireRole(role, { verified = false } = {}) {
  return async (req, res, next) => {
    if (!req.user?.email) return res.status(401).json({ success: false, message: "A valid access token is required" });
    const user = await User.findOne({ email: req.user.email }).lean();
    if (!user) return res.status(401).json({ success: false, message: "Account not found" });
    if (user.role !== role) return forbidden(res, "Your account does not have access to this resource");
    if (verified && user.isVerified !== true) {
      return forbidden(res, "Your account is waiting for admin verification. You can create batches after you are verified.");
    }
    req.user = { ...req.user, id: user._id.toString(), name: user.name, role: user.role, isVerified: user.isVerified === true, farmName: user.farmName, district: user.district };
    return next();
  };
}

export const verifyUser = requireRole("user");
export const verifyOperator = requireRole("operator");
// Creating or changing a batch also needs a verified operator.
export const verifyVerifiedOperator = requireRole("operator", { verified: true });
export const verifyAdmin = requireRole("admin");
