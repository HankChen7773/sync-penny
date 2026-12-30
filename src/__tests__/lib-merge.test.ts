import { describe, expect, it } from 'vitest'
import { mergeRemoteTransactions } from '../lib/merge'
import type { Transaction } from '../types'

function tx(partial: Partial<Transaction> & { id: string }): Transaction {
  return {
    date: '2026-12-01',
    type: 'expense',
    category: '其他',
    amount: 100,
    accountId: 'cash',
    note: '',
    createdAt: '2026-12-01 00:00:00',
    synced: true,
    syncState: 'synced',
    currency: 'TWD',
    ...partial,
  }
}

describe('mergeRemoteTransactions', () => {
  it('遠端獨有保留；本機已同步但遠端已刪的丟棄', () => {
    const merged = mergeRemoteTransactions(
      [tx({ id: 'remote-only' })],
      [tx({ id: 'deleted-remotely' })],
    )
    expect(merged.map((t) => t.id)).toEqual(['remote-only'])
  })

  it('本機待新增（遠端尚無）保留', () => {
    const local = tx({ id: 'new', synced: false, syncState: 'pendingCreate' })
    const merged = mergeRemoteTransactions([tx({ id: 'r' })], [local])
    expect(merged.map((t) => t.id).sort()).toEqual(['new', 'r'])
  })

  it('待更新覆蓋遠端版本', () => {
    const remote = tx({ id: 'a', amount: 100 })
    const local = tx({ id: 'a', amount: 200, synced: false, syncState: 'pendingUpdate' })
    const merged = mergeRemoteTransactions([remote], [local])
    expect(merged).toHaveLength(1)
    expect(merged[0].amount).toBe(200)
  })

  it('待刪除墓碑覆蓋遠端（不被 pull 復活）', () => {
    const remote = tx({ id: 'a' })
    const local = tx({ id: 'a', synced: false, syncState: 'pendingDelete' })
    const merged = mergeRemoteTransactions([remote], [local])
    expect(merged).toHaveLength(1)
    expect(merged[0].syncState).toBe('pendingDelete')
  })

  it('已同步本機以遠端版本為準', () => {
    const remote = tx({ id: 'a', amount: 999 })
    const local = tx({ id: 'a', amount: 100 })
    expect(mergeRemoteTransactions([remote], [local])[0].amount).toBe(999)
  })

  it('舊資料無 syncState：synced 旗標推導狀態', () => {
    const unsynced = tx({ id: 'u', synced: false, syncState: undefined })
    const syncedGone = tx({ id: 'g', synced: true, syncState: undefined })
    const merged = mergeRemoteTransactions([], [unsynced, syncedGone])
    expect(merged.map((t) => t.id)).toEqual(['u'])
  })

  it('現況紀錄：遠端順序反轉後輸出，本機待辦附加在後', () => {
    const merged = mergeRemoteTransactions(
      [tx({ id: 'r1' }), tx({ id: 'r2' }), tx({ id: 'r3' })],
      [tx({ id: 'local-new', synced: false, syncState: 'pendingCreate' })],
    )
    expect(merged.map((t) => t.id)).toEqual(['r3', 'r2', 'r1', 'local-new'])
  })
})
