export function batchTerms(batch) {
  return {
    minimumOrderGrams: batch.minimumOrderGrams ?? Math.min(1000, batch.totalQuantityGrams),
    deliveryFeeMinor: batch.deliveryFeeMinor ?? 0,
  };
}
