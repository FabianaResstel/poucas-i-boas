export function canSetSoldWithGenericWrite(method, requestedStatus, currentStatus) {
  if (requestedStatus !== 'sold') return true
  return method === 'PUT' && currentStatus === 'sold'
}
