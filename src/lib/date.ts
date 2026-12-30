export function taipeiDateString(date: Date): string {
  // en-CA 格式為 YYYY-MM-DD；固定 Asia/Taipei，不受裝置時區影響
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export function getTodayDateString(now: Date = new Date()): string {
  return taipeiDateString(now)
}

export function getYesterdayDateString(now: Date = new Date()): string {
  return taipeiDateString(new Date(now.getTime() - 24 * 60 * 60 * 1000))
}

export function getCurrentMonthRange(today: string = getTodayDateString()): {
  start: string
  end: string
} {
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const lastDay = new Date(year, month, 0).getDate()
  return {
    start: `${today.slice(0, 7)}-01`,
    end: `${today.slice(0, 7)}-${String(lastDay).padStart(2, '0')}`,
  }
}

export function getScheduledDateForMonth(monthStr: string, dayOfMonth: number): string {
  const [yStr, mStr] = monthStr.split('-')
  const year = Number(yStr) || 2026
  const month = Number(mStr) || 1
  const maxDay = new Date(year, month, 0).getDate()
  const clampedDay = Math.min(Math.max(1, Math.floor(dayOfMonth)), maxDay)
  return `${year}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`
}
