import type { FamilyMember, FamilyRequest } from '../types'

export const FAMILY_CATEGORY = '家人通知'
export const FAMILY_RETENTION_DAYS = 500
export const FAMILY_PROCESSING_TIMEOUT_MS = 10 * 60 * 1000

/** 暱稱正規化：去頭尾空白、英文不分大小寫 */
export function normalizeNickname(name: string): string {
  return name.trim().toLowerCase()
}

/** 暱稱是否已被其他成員使用（excludeMemberId 為自己改名時排除自己） */
export function isNicknameTaken(
  members: FamilyMember[],
  name: string,
  excludeMemberId = '',
): boolean {
  const target = normalizeNickname(name)
  if (!target) return false
  return members.some(
    (m) => m.memberId !== excludeMemberId && normalizeNickname(m.displayName) === target,
  )
}

/** createdAt（台灣時間字串）是否超過保留天數；解析失敗視為未過期，避免誤刪 */
export function isFamilyRequestExpired(createdAt: string, now: Date): boolean {
  const created = Date.parse(createdAt.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(created)) return false
  return now.getTime() - created > FAMILY_RETENTION_DAYS * 24 * 60 * 60 * 1000
}

/** processing 是否卡死超過時限（以 updatedAt 台灣時間字串判斷） */
export function isProcessingStale(req: FamilyRequest, now: Date): boolean {
  if (req.status !== 'processing') return false
  const updated = Date.parse(req.updatedAt.replace(' ', 'T') + '+08:00')
  if (!Number.isFinite(updated)) return true
  return now.getTime() - updated > FAMILY_PROCESSING_TIMEOUT_MS
}

export interface FamilySyncPlan {
  /** 超過 500 天、應刪除的 requestId */
  deleteIds: string[]
  /** processing 卡死、應退回 pending 的 requestId */
  resetIds: string[]
  /** 清理後保留的請求（reset 已套用） */
  kept: FamilyRequest[]
}

export function planFamilySync(requests: FamilyRequest[], now: Date): FamilySyncPlan {
  const deleteIds: string[] = []
  const resetIds: string[] = []
  const kept: FamilyRequest[] = []
  for (const req of requests) {
    if (isFamilyRequestExpired(req.createdAt, now)) {
      deleteIds.push(req.requestId)
      continue
    }
    if (isProcessingStale(req, now)) {
      resetIds.push(req.requestId)
      kept.push({ ...req, status: 'pending' })
      continue
    }
    kept.push(req)
  }
  return { deleteIds, resetIds, kept }
}

export const FAMILY_STATUS_LABELS: Record<FamilyRequest['status'], string> = {
  pending: '待處理',
  processing: '入帳中',
  accepted: '已入帳',
  rejected: '已拒絕',
  cancelled: '已取消',
}
