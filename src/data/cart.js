export function getUniqueCartItems(items) {
  const seen = new Set()
  const uniqueItems = []

  for (const item of items) {
    const productId = item?.product?.id
    if (!productId || seen.has(productId)) continue
    seen.add(productId)
    uniqueItems.push({ ...item, quantity: 1 })
  }

  return uniqueItems
}

export function addUniqueBagToCart(items, product) {
  const uniqueItems = getUniqueCartItems(items)
  if ((product.status ?? 'available') !== 'available'
    || uniqueItems.some((item) => item.product.id === product.id)) return uniqueItems

  return [...uniqueItems, { product, quantity: 1 }]
}

export function countUniqueBags(items) {
  return getUniqueCartItems(items).length
}
