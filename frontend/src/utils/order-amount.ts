// 美元以外的美元类币种及日元等直接标代码，避免与美元、人民币混淆。
const symbols: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', CNY: '¥' }

export function formatAmount(amount: number | string | null | undefined, currency: string | null) {
  if (amount == null || amount === '' || !Number.isFinite(Number(amount))) return '-'
  const code = currency?.trim().toUpperCase()
  const prefix = code ? symbols[code] ?? `${code} ` : ''
  const value = Number(amount)
  return `${value < 0 ? '-' : ''}${prefix}${Math.abs(value).toFixed(2)}`
}
