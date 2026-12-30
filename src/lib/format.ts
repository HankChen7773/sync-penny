const CURRENCY_SYMBOLS: Record<string, string> = {
  TWD: '$', USD: '$', HKD: '$', AUD: '$', CAD: '$', SGD: '$', NZD: '$',
  JPY: '¥', CNY: '¥', EUR: '€', GBP: '£', KRW: '₩', THB: '฿',
  VND: '₫', PHP: '₱', INR: '₹', RUB: '₽', TRY: '₺',
}

export function formatMoney(amount: number, currency?: string): string {
  const sign = amount < 0 ? '-' : ''
  const abs = Math.abs(amount).toLocaleString(undefined, { maximumFractionDigits: 2 })
  const symbol = (currency && CURRENCY_SYMBOLS[currency]) || '$'
  return `${sign}${symbol}${abs}`
}

/** 金額四捨五入到分 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100
}
