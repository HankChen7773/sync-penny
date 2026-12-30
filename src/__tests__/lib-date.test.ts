import { describe, expect, it } from 'vitest'
import {
  getCurrentMonthRange,
  getScheduledDateForMonth,
  getTodayDateString,
  getYesterdayDateString,
  taipeiDateString,
} from '../lib/date'

describe('taipeiDateString / getTodayDateString', () => {
  it('台灣時間午夜邊界：UTC 15:59 仍當日、16:00 已隔日', () => {
    expect(taipeiDateString(new Date('2026-12-30T15:59:59Z'))).toBe('2026-12-30')
    expect(taipeiDateString(new Date('2026-12-30T16:00:00Z'))).toBe('2026-12-31')
  })

  it('跨年邊界', () => {
    expect(getTodayDateString(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01')
  })

  it('昨天跨月邊界', () => {
    // 台灣時間 2026-03-01 00:30
    expect(getYesterdayDateString(new Date('2026-02-28T16:30:00Z'))).toBe('2026-02-28')
  })
})

describe('getCurrentMonthRange', () => {
  it('一般月份與閏年 2 月', () => {
    expect(getCurrentMonthRange('2026-12-30')).toEqual({ start: '2026-12-01', end: '2026-12-31' })
    expect(getCurrentMonthRange('2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
    expect(getCurrentMonthRange('2026-02-10')).toEqual({ start: '2026-02-01', end: '2026-02-28' })
  })
})

describe('getScheduledDateForMonth 月底夾日', () => {
  it('31 日遇小月夾到月底', () => {
    expect(getScheduledDateForMonth('2026-02', 31)).toBe('2026-02-28')
    expect(getScheduledDateForMonth('2028-02', 31)).toBe('2028-02-29')
    expect(getScheduledDateForMonth('2026-04', 31)).toBe('2026-04-30')
    expect(getScheduledDateForMonth('2026-01', 31)).toBe('2026-01-31')
  })

  it('一般日期與邊界值', () => {
    expect(getScheduledDateForMonth('2026-03', 15)).toBe('2026-03-15')
    expect(getScheduledDateForMonth('2026-03', 1)).toBe('2026-03-01')
    expect(getScheduledDateForMonth('2026-03', 0)).toBe('2026-03-01')
  })
})
