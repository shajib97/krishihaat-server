export const cropCategories = Object.freeze(["Fruit", "Vegetable", "Rice & Grain", "Fish", "Honey & Dairy", "Spice"]);

export const legacyCropCategories = Object.freeze({
  Vegetables: "Vegetable",
  Fruits: "Fruit",
  "Grains & pulses": "Rice & Grain",
});

export const storedCropCategories = Object.freeze([...cropCategories, ...Object.keys(legacyCropCategories)]);

export function normalizeCropCategory(value) {
  return Object.hasOwn(legacyCropCategories, value) ? legacyCropCategories[value] : value;
}

export function cropCategoryFilter(value) {
  const category = normalizeCropCategory(value);
  return { $in: storedCropCategories.filter(candidate => normalizeCropCategory(candidate) === category) };
}
