// 5K-4b: CEP → state (UF), from the Correios CEP ranges per state (owner checked the table,
// 2026-12-01). No network, no package. Shared by the checkout and the Worker.
// Each row: [first 5 digits, last 5 digits, UF]. Some states have two ranges (AM, DF, GO).
const CEP_RANGES = [
  [1000, 19999, 'SP'],
  [20000, 28999, 'RJ'],
  [29000, 29999, 'ES'],
  [30000, 39999, 'MG'],
  [40000, 48999, 'BA'],
  [49000, 49999, 'SE'],
  [50000, 56999, 'PE'],
  [57000, 57999, 'AL'],
  [58000, 58999, 'PB'],
  [59000, 59999, 'RN'],
  [60000, 63999, 'CE'],
  [64000, 64999, 'PI'],
  [65000, 65999, 'MA'],
  [66000, 68899, 'PA'],
  [68900, 68999, 'AP'],
  [69000, 69299, 'AM'],
  [69300, 69399, 'RR'],
  [69400, 69899, 'AM'],
  [69900, 69999, 'AC'],
  [70000, 72799, 'DF'],
  [72800, 72999, 'GO'],
  [73000, 73699, 'DF'],
  [73700, 76799, 'GO'],
  [76800, 76999, 'RO'],
  [77000, 77999, 'TO'],
  [78000, 78999, 'MT'],
  [79000, 79999, 'MS'],
  [80000, 87999, 'PR'],
  [88000, 89999, 'SC'],
  [90000, 99999, 'RS'],
]

// Returns the UF ('SP', 'ES', ...) or null when the CEP is not 8 digits or not in any range.
export function cepToUf(cep) {
  const digits = String(cep ?? '').replace(/\D/g, '')
  if (!/^\d{8}$/.test(digits)) return null
  const prefix = Number(digits.slice(0, 5))
  const row = CEP_RANGES.find(([first, last]) => prefix >= first && prefix <= last)
  return row ? row[2] : null
}

export function formatCepDisplay(cep) {
  const digits = String(cep ?? '').replace(/\D/g, '')
  return digits.length === 8 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits
}
