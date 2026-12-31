/**
 * IndexedDB 快取層：大資料（交易/發票/家人通知等）存 IndexedDB，
 * localStorage 只留設定與密鑰，避開約 5MB 上限。
 * 介面維持同步讀取（記憶體快取），寫入以佇列非同步落盤。
 */

export interface KeyValueAdapter {
  getAll(): Promise<Map<string, string>>
  put(key: string, value: string): Promise<void>
  clear(): Promise<void>
}

export interface LegacyStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type CacheMode = 'indexeddb' | 'localstorage'

export class BigDataCache {
  private cache = new Map<string, string>()
  private adapter: KeyValueAdapter | null = null
  private legacy: LegacyStorage
  private keys: string[]
  private queue: Promise<void> = Promise.resolve()
  private onError: ((message: string) => void) | null = null
  mode: CacheMode = 'localstorage'
  migratedFromLegacy = false

  constructor(keys: string[], legacy: LegacyStorage) {
    this.keys = keys
    this.legacy = legacy
  }

  setErrorHandler(handler: ((message: string) => void) | null) {
    this.onError = handler
  }

  /**
   * 初始化：IndexedDB 有資料以它為準（缺的 key 用 localStorage 補）；
   * IndexedDB 空而 localStorage 有資料時遷移過去並驗證；
   * IndexedDB 不可用時退回 localStorage 模式。
   */
  async init(adapter: KeyValueAdapter | null): Promise<CacheMode> {
    const legacyValues = new Map<string, string>()
    for (const key of this.keys) {
      const raw = this.legacy.getItem(key)
      if (raw !== null) legacyValues.set(key, raw)
    }
    if (!adapter) {
      this.cache = legacyValues
      this.mode = 'localstorage'
      return this.mode
    }
    try {
      const stored = await adapter.getAll()
      const merged = new Map<string, string>()
      for (const key of this.keys) {
        const value = stored.get(key) ?? legacyValues.get(key)
        if (value !== undefined) merged.set(key, value)
      }
      this.cache = merged
      this.adapter = adapter
      this.mode = 'indexeddb'
      // 遷移：localStorage 有、IndexedDB 沒有的 key 寫入並驗證
      const toMigrate = this.keys.filter(
        (key) => legacyValues.has(key) && !stored.has(key),
      )
      if (toMigrate.length > 0) {
        for (const key of toMigrate) {
          await adapter.put(key, legacyValues.get(key)!)
        }
        const verify = await adapter.getAll()
        for (const key of toMigrate) {
          if (verify.get(key) !== legacyValues.get(key)) {
            throw new Error(`IndexedDB 遷移驗證失敗：${key}`)
          }
        }
        this.migratedFromLegacy = true
      }
      return this.mode
    } catch {
      // IndexedDB 異常：退回 localStorage，資料仍以舊快取為準
      this.adapter = null
      this.cache = legacyValues
      this.mode = 'localstorage'
      return this.mode
    }
  }

  getRaw(key: string): string | null {
    if (this.mode === 'indexeddb') {
      return this.cache.has(key) ? this.cache.get(key)! : null
    }
    return this.legacy.getItem(key)
  }

  setRaw(key: string, value: string): void {
    this.cache.set(key, value)
    if (this.mode !== 'indexeddb' || !this.adapter) {
      try {
        this.legacy.setItem(key, value)
      } catch {
        this.onError?.('本機儲存已滿或異常，最新變更可能未保存，請盡快同步至 Google Sheet')
      }
      return
    }
    const adapter = this.adapter
    this.queue = this.queue
      .then(() => adapter.put(key, value))
      .catch(() => {
        // IndexedDB 寫入失敗：嘗試退回 localStorage 保存這一份
        try {
          this.legacy.setItem(key, value)
        } catch {
          this.onError?.('本機儲存已滿或異常，最新變更可能未保存，請盡快同步至 Google Sheet')
        }
      })
  }

  /** 等待所有排隊寫入完成（清除/測試/離開前用） */
  async flush(): Promise<void> {
    await this.queue
  }

  clearAll(): void {
    this.cache.clear()
    for (const key of this.keys) {
      this.legacy.removeItem(key)
      this.legacy.removeItem(`${key}_corrupt_backup`)
    }
    if (this.mode === 'indexeddb' && this.adapter) {
      const adapter = this.adapter
      this.queue = this.queue.then(() => adapter.clear()).catch(() => undefined)
    }
  }
}

/** 真實 IndexedDB adapter；環境不支援時回 null */
export function createIndexedDbAdapter(
  dbName = 'sync-penny-cache',
  storeName = 'kv',
): KeyValueAdapter | null {
  if (typeof indexedDB === 'undefined') return null
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(storeName)) {
          req.result.createObjectStore(storeName)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      req.onblocked = () => reject(new Error('IndexedDB 被其他分頁擋住'))
    })
  const run = async <T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode)
        const req = fn(tx.objectStore(storeName))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
        tx.onerror = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    async getAll() {
      const db = await open()
      try {
        return await new Promise<Map<string, string>>((resolve, reject) => {
          const tx = db.transaction(storeName, 'readonly')
          const store = tx.objectStore(storeName)
          const keysReq = store.getAllKeys()
          const valuesReq = store.getAll()
          tx.oncomplete = () => {
            const map = new Map<string, string>()
            const keys = keysReq.result as IDBValidKey[]
            const values = valuesReq.result as unknown[]
            keys.forEach((k, i) => {
              if (typeof k === 'string' && typeof values[i] === 'string') {
                map.set(k, values[i] as string)
              }
            })
            resolve(map)
          }
          tx.onerror = () => reject(tx.error)
        })
      } finally {
        db.close()
      }
    },
    put: (key, value) => run('readwrite', (store) => store.put(value, key)).then(() => undefined),
    clear: () => run('readwrite', (store) => store.clear()).then(() => undefined),
  }
}
