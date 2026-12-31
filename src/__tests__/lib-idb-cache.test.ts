import { describe, expect, it, vi } from 'vitest'
import {
  BigDataCache,
  type KeyValueAdapter,
  type LegacyStorage,
} from '../lib/idb-cache'

const KEYS = ['tx', 'invoices', 'family']

class FakeLegacy implements LegacyStorage {
  map = new Map<string, string>()
  failSet = false
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setItem(key: string, value: string) {
    if (this.failSet) throw new Error('quota')
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
}

class FakeAdapter implements KeyValueAdapter {
  map = new Map<string, string>()
  failPut = false
  failGetAll = false
  async getAll() {
    if (this.failGetAll) throw new Error('idb broken')
    return new Map(this.map)
  }
  async put(key: string, value: string) {
    if (this.failPut) throw new Error('idb put failed')
    this.map.set(key, value)
  }
  async clear() {
    this.map.clear()
  }
}

describe('BigDataCache IndexedDB 遷移', () => {
  it('IndexedDB 空、localStorage 有資料：遷移並驗證，舊資料保留', async () => {
    const legacy = new FakeLegacy()
    legacy.setItem('tx', '[{"id":"1"}]')
    legacy.setItem('invoices', '[]')
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    const mode = await cache.init(adapter)
    expect(mode).toBe('indexeddb')
    expect(cache.migratedFromLegacy).toBe(true)
    expect(adapter.map.get('tx')).toBe('[{"id":"1"}]')
    expect(cache.getRaw('tx')).toBe('[{"id":"1"}]')
    // 舊 localStorage 保留作回滾快照
    expect(legacy.getItem('tx')).toBe('[{"id":"1"}]')
  })

  it('IndexedDB 已有資料：以它為準，缺的 key 用 localStorage 補並遷移', async () => {
    const legacy = new FakeLegacy()
    legacy.setItem('tx', 'old')
    legacy.setItem('family', '{"members":[]}')
    const adapter = new FakeAdapter()
    adapter.map.set('tx', 'new')
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    expect(cache.getRaw('tx')).toBe('new')
    expect(cache.getRaw('family')).toBe('{"members":[]}')
    expect(adapter.map.get('family')).toBe('{"members":[]}')
  })

  it('IndexedDB 不可用（null）：退回 localStorage 模式讀寫', async () => {
    const legacy = new FakeLegacy()
    legacy.setItem('tx', 'abc')
    const cache = new BigDataCache(KEYS, legacy)
    expect(await cache.init(null)).toBe('localstorage')
    expect(cache.getRaw('tx')).toBe('abc')
    cache.setRaw('tx', 'def')
    expect(legacy.getItem('tx')).toBe('def')
  })

  it('IndexedDB 讀取異常：退回 localStorage，不遺失舊資料', async () => {
    const legacy = new FakeLegacy()
    legacy.setItem('tx', 'keep-me')
    const adapter = new FakeAdapter()
    adapter.failGetAll = true
    const cache = new BigDataCache(KEYS, legacy)
    expect(await cache.init(adapter)).toBe('localstorage')
    expect(cache.getRaw('tx')).toBe('keep-me')
  })

  it('寫入走佇列落盤，flush 後 IndexedDB 有最新值且不寫 localStorage', async () => {
    const legacy = new FakeLegacy()
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    cache.setRaw('tx', 'v1')
    cache.setRaw('tx', 'v2')
    expect(cache.getRaw('tx')).toBe('v2')
    await cache.flush()
    expect(adapter.map.get('tx')).toBe('v2')
    expect(legacy.getItem('tx')).toBeNull()
  })

  it('IndexedDB 寫入失敗：退回 localStorage 保存該份', async () => {
    const legacy = new FakeLegacy()
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    adapter.failPut = true
    cache.setRaw('tx', 'rescue')
    await cache.flush()
    expect(legacy.getItem('tx')).toBe('rescue')
  })

  it('IndexedDB 與 localStorage 都寫不進：觸發錯誤通知', async () => {
    const legacy = new FakeLegacy()
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    const onError = vi.fn()
    cache.setErrorHandler(onError)
    adapter.failPut = true
    legacy.failSet = true
    cache.setRaw('tx', 'lost')
    await cache.flush()
    expect(onError).toHaveBeenCalledOnce()
  })

  it('clearAll：記憶體、localStorage、IndexedDB 一併清除，之後寫入不復活舊值', async () => {
    const legacy = new FakeLegacy()
    legacy.setItem('tx', 'old')
    legacy.setItem('tx_corrupt_backup', 'bad')
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    cache.setRaw('tx', 'pending-write')
    cache.clearAll()
    cache.setRaw('tx', '[]')
    await cache.flush()
    expect(cache.getRaw('tx')).toBe('[]')
    expect(adapter.map.get('tx')).toBe('[]')
    expect(legacy.getItem('tx')).toBeNull()
    expect(legacy.getItem('tx_corrupt_backup')).toBeNull()
  })

  it('待同步紀錄隨遷移保留（syncState 不遺失）', async () => {
    const legacy = new FakeLegacy()
    const pending = JSON.stringify([
      { id: 'TX-1', syncState: 'pendingCreate' },
      { id: 'TX-2', syncState: 'pendingDelete' },
    ])
    legacy.setItem('tx', pending)
    const adapter = new FakeAdapter()
    const cache = new BigDataCache(KEYS, legacy)
    await cache.init(adapter)
    expect(JSON.parse(cache.getRaw('tx')!)).toEqual(JSON.parse(pending))
    expect(JSON.parse(adapter.map.get('tx')!)).toEqual(JSON.parse(pending))
  })
})
