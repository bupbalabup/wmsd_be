const PRICE_FIELDS = new Set([
  'unitSellingPrice',
  'unitPurchasePrice',
  'lineAmount',
  'orderAmount',
  'totalAmount',
  'salePriceSnapshot',
  'unitReturnPrice',
  'saleUnitPrice',
  'saleBaseUnitsPerUnit',
  'saleCurrencyCode',
  'saleUnit',
]);

export function redactPrices(value) {
  if (Array.isArray(value)) return value.map(redactPrices);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PRICE_FIELDS.has(key))
      .map(([key, child]) => [key, redactPrices(child)]),
  );
}
