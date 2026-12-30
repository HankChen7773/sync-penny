import type { Transaction } from '../types'

/** pull 合併：遠端為基準，本機待辦（待新增/待更新/待刪除）優先保留 */
export function mergeRemoteTransactions(
  remoteTx: Transaction[],
  localTx: Transaction[],
): Transaction[] {
  const localById = new Map(localTx.map((t) => [t.id, t]))
  const merged: Transaction[] = []
  const seen = new Set<string>()
  for (const remote of [...remoteTx].reverse()) {
    seen.add(remote.id)
    const local = localById.get(remote.id)
    const state = local?.syncState ?? (local?.synced ? 'synced' : 'pendingCreate')
    if (local && state !== 'synced') merged.push(local)
    else merged.push(remote)
  }
  for (const local of localTx) {
    if (seen.has(local.id)) continue
    const state = local.syncState ?? (local.synced ? 'synced' : 'pendingCreate')
    if (state !== 'synced') merged.push(local)
  }
  return merged
}
