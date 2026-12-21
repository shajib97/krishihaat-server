export const districts = [
  "Bagerhat", "Bandarban", "Barguna", "Barishal", "Bhola", "Bogura", "Brahmanbaria", "Chandpur",
  "Chattogram", "Chuadanga", "Cox's Bazar", "Cumilla", "Dhaka", "Dinajpur", "Faridpur", "Feni",
  "Gaibandha", "Gazipur", "Gopalganj", "Habiganj", "Jamalpur", "Jashore", "Jhalakathi", "Jhenaidah",
  "Joypurhat", "Khagrachhari", "Khulna", "Kishoreganj", "Kurigram", "Kushtia", "Lakshmipur", "Lalmonirhat",
  "Madaripur", "Magura", "Manikganj", "Meherpur", "Moulvibazar", "Munshiganj", "Mymensingh", "Naogaon",
  "Narail", "Narayanganj", "Narsingdi", "Natore", "Netrokona", "Nilphamari", "Noakhali", "Pabna",
  "Panchagarh", "Patuakhali", "Pirojpur", "Rajbari", "Rajshahi", "Rangamati", "Rangpur", "Satkhira",
  "Shariatpur", "Sherpur", "Sirajganj", "Sunamganj", "Sylhet", "Tangail", "Thakurgaon", "Chapainawabganj",
].sort();

export class ProfileInputError extends Error {}

function optionalText(value, label, maximum, multiline = false) {
  if (value === null || value === "") return null;
  const invalidControls = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
  if (typeof value !== "string" || value.length > maximum || invalidControls.test(value)) {
    throw new ProfileInputError("Enter a valid " + label + ".");
  }
  return value.trim() || null;
}

export function normalizeProfileFields(input) {
  const result = {};
  if (Object.hasOwn(input, "phone")) {
    const phone = optionalText(input.phone, "phone number", 32);
    if (phone && (!/^\+?[0-9][0-9 ().-]*[0-9]$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, "")))) {
      throw new ProfileInputError("Enter a valid contact phone number.");
    }
    result.phone = phone;
  }
  if (Object.hasOwn(input, "district")) {
    const district = optionalText(input.district, "district", 80);
    if (district && !districts.includes(district)) throw new ProfileInputError("Select a Bangladesh district.");
    result.district = district;
  }
  if (Object.hasOwn(input, "farmName")) result.farmName = optionalText(input.farmName, "farm name", 160);
  if (Object.hasOwn(input, "address")) result.address = optionalText(input.address, "address", 500, true);
  return result;
}

export function normalizeProfileImage(value) {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 70000) throw new ProfileInputError("Choose a profile photo smaller than 50 KB.");
  // Google account images are the only external image origins we accept. Uploaded
  // profile photos are bounded, inert raster data, never SVG or arbitrary URLs.
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port &&
        (url.hostname === "googleusercontent.com" || url.hostname.endsWith(".googleusercontent.com"))) return url.href;
  } catch { /* Check uploaded raster format below. */ }
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (match) {
    const bytes = Buffer.from(match[2], "base64");
    const valid = (match[1] === "jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
      (match[1] === "png" && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
      (match[1] === "webp" && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP");
    if (valid && bytes.length <= 50 * 1024) return value;
  }
  throw new ProfileInputError("Choose a valid JPEG, PNG or WebP profile photo.");
}
