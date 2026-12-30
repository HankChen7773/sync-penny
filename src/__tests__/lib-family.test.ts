import { describe, expect, it } from 'vitest'
import {
  isFamilyRequestExpired,
  isNicknameTaken,
  isProcessingStale,
  planFamilySync,
} from '../lib/family'
import type { FamilyMember, FamilyRequest } from '../types'

const member = (id: string, name: string): FamilyMember => ({
  memberId: id,
  displayName: name,
  joinedAt: '2026-12-30 22:00:00',
  isActive: true,
  ledgerSpreadsheetId: '',
})

const req = (patch: Partial<FamilyRequest>): FamilyRequest => ({
  requestId: 'REQ-1',
  senderId: 'MEM-A',
  senderName: '甲',
  recipientId: 'MEM-B',
  recipientName: '乙',
  date: '2026-12-30',
  type: 'expense',
  amount: 100,
  currency: 'TWD',
  note: '',
  status: 'pending',
  createdAt: '2026-12-30 22:00:00',
  handledAt: '',
  acceptedTxId: '',
  updatedAt: '2026-12-30 22:00:00',
  sourceTxId: '',
  ...patch,
})

describe('暱稱唯一性', () => {
  it('完全相同擋下', () => {
    expect(isNicknameTaken([member('MEM-A', '媽媽')], '媽媽')).toBe(true)
  })
  it('頭尾空白與英文大小寫視為重複', () => {
    expect(isNicknameTaken([member('MEM-A', 'Mom')], ' mom ')).toBe(true)
  })
  it('不同暱稱可加入，自己改名排除自己', () => {
    expect(isNicknameTaken([member('MEM-A', '媽媽')], '爸爸')).toBe(false)
    expect(isNicknameTaken([member('MEM-A', '媽媽')], '媽媽', 'MEM-A')).toBe(false)
  })
})

describe('500 天保留', () => {
  const now = new Date('2026-12-30T22:00:00+08:00')
  it('500 天內保留、超過刪除', () => {
    expect(isFamilyRequestExpired('2025-08-17 22:00:01', now)).toBe(false)
    expect(isFamilyRequestExpired('2025-08-16 21:59:59', now)).toBe(true)
  })
  it('解析失敗不過期，避免誤刪', () => {
    expect(isFamilyRequestExpired('', now)).toBe(false)
  })
})

describe('processing 卡死', () => {
  const now = new Date('2026-12-30T22:00:00+08:00')
  it('10 分鐘內不退回、超過退回', () => {
    expect(isProcessingStale(req({ status: 'processing', updatedAt: '2026-12-30 21:55:00' }), now)).toBe(false)
    expect(isProcessingStale(req({ status: 'processing', updatedAt: '2026-12-30 21:49:59' }), now)).toBe(true)
  })
  it('非 processing 不判斷', () => {
    expect(isProcessingStale(req({ status: 'pending', updatedAt: '2020-01-01 00:00:00' }), now)).toBe(false)
  })
})

describe('planFamilySync', () => {
  it('刪除過期、退回卡死、保留其餘', () => {
    const now = new Date('2026-12-30T22:00:00+08:00')
    const plan = planFamilySync(
      [
        req({ requestId: 'OLD', createdAt: '2025-01-01 00:00:00' }),
        req({ requestId: 'STALE', status: 'processing', updatedAt: '2026-12-30 21:00:00' }),
        req({ requestId: 'OK' }),
        req({ requestId: 'DONE', status: 'accepted', createdAt: '2025-01-01 00:00:00' }),
      ],
      now,
    )
    expect(plan.deleteIds.sort()).toEqual(['DONE', 'OLD'])
    expect(plan.resetIds).toEqual(['STALE'])
    expect(plan.kept.map((r) => r.requestId).sort()).toEqual(['OK', 'STALE'])
    expect(plan.kept.find((r) => r.requestId === 'STALE')?.status).toBe('pending')
  })
})
