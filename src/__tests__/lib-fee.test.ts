import { describe, expect, it } from 'vitest'
import { feeTxId, findFeeTx, isFeeTx } from '../lib/fee'
import type { Transaction } from '../types'

function tx(partial: Partial<Transaction> & { id: string }): Transaction {
  return {
    date: '2026-12-01',
    type: 'expense',
    category: '其他',
    amount: 15,
    accountId: 'cash',
    note: '',
    createdAt: '2026-12-01 00:00:00',
    synced: true,
    syncState: 'synced',
    currency: 'TWD',
    ...partial,
  }
}

const main = tx({ id: 'TRF-1', type: 'transfer', category: '轉帳', amount: 1000 })

describe('feeTxId / isFeeTx / findFeeTx', () => {
  it('feeTxId 為 FEE-<主轉帳ID>', () => {
    expect(feeTxId('TRF-1')).toBe('FEE-TRF-1')
  })

  it('新 ID 手續費辨識（不靠分類名稱）', () => {
    const fee = tx({ id: 'FEE-TRF-1', category: '其他支出', relatedId: 'TRF-1' })
    expect(isFeeTx(fee, [main, fee])).toBe(true)
    expect(findFeeTx([main, fee], 'TRF-1')?.id).toBe('FEE-TRF-1')
  })

  it('舊紀錄隨機 ID 靠分類名稱後備辨識', () => {
    const fee = tx({ id: 'EXP-old-123', category: '手續費', relatedId: 'TRF-1' })
    expect(isFeeTx(fee, [main, fee])).toBe(true)
    expect(findFeeTx([main, fee], 'TRF-1')?.id).toBe('EXP-old-123')
  })

  it('孤兒手續費（主轉帳不存在）不算鎖定', () => {
    const fee = tx({ id: 'FEE-TRF-1', category: '手續費', relatedId: 'TRF-1' })
    expect(isFeeTx(fee, [fee])).toBe(false)
  })

  it('relatedId 指向非轉帳、或本身非支出，不算手續費', () => {
    const expense = tx({ id: 'EXP-1' })
    const fee = tx({ id: 'FEE-EXP-1', category: '手續費', relatedId: 'EXP-1' })
    expect(isFeeTx(fee, [expense, fee])).toBe(false)
    const income = tx({ id: 'FEE-TRF-1', type: 'income', relatedId: 'TRF-1' })
    expect(isFeeTx(income, [main, income])).toBe(false)
  })

  it('一般支出（無 relatedId）不算；findFeeTx 查無回 undefined', () => {
    const normal = tx({ id: 'EXP-2', category: '手續費' })
    expect(isFeeTx(normal, [main, normal])).toBe(false)
    expect(findFeeTx([main, normal], 'TRF-1')).toBeUndefined()
    expect(findFeeTx([main], 'TRF-不存在')).toBeUndefined()
  })

  it('findFeeTx 只找指定主轉帳的手續費', () => {
    const main2 = tx({ id: 'TRF-2', type: 'transfer', category: '轉帳' })
    const fee2 = tx({ id: 'FEE-TRF-2', relatedId: 'TRF-2' })
    expect(findFeeTx([main, main2, fee2], 'TRF-1')).toBeUndefined()
    expect(findFeeTx([main, main2, fee2], 'TRF-2')?.id).toBe('FEE-TRF-2')
  })
})
