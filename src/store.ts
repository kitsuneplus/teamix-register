import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { exportBackup, restoreBackup, type Backup } from './db/backup'
import {
  cancelSale, clearAll, loadAll, markSynced, openDb, saveEvent, saveSale, setSyncConfig, type AppData, type Db,
} from './db/db'
import type { CartQty, EventInfo, EventItem, Product, Sale } from './domain/types'
import { sampleData } from './sample'
import { BATCH_SIZE, checkConnection, pendingSales, sendSales, type SyncConfig } from './sync/sync'

const RETRY_MS = 60_000

export function newId(): string {
  // randomUUIDはHTTPSでしか使えないため、試用中のHTTP接続用に代替を持つ
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

export type Store = ReturnType<typeof useStore>

export function useStore() {
  const db = useRef<Db | null>(null)
  const current = useRef<AppData | null>(null)
  const cartVersion = useRef(0)
  const [data, setData] = useState<AppData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sending = useRef(false)
  const [sync, setSync] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null })

  const show = useCallback((next: AppData) => {
    current.current = next
    setData(next)
  }, [])

  const fail = useCallback((e: unknown) => {
    console.error(e)
    setError(`保存または読み込みに失敗しました（${e instanceof Error ? e.message : String(e)}）`)
  }, [])

  const reload = useCallback(async () => {
    const version = cartVersion.current
    const next = await loadAll(db.current!)
    // 読み込み中に商品が追加されていたら、そのカートを優先する
    if (version !== cartVersion.current) next.cart = current.current?.cart
    show(next)
  }, [show])

  useEffect(() => {
    let closed = false
    openDb().then(async (opened) => {
      if (closed) return opened.close()
      db.current = opened
      await reload()
    }).catch(fail)
    const onVisible = () => {
      if (document.visibilityState === 'visible' && db.current) reload().catch(fail)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      closed = true
      document.removeEventListener('visibilitychange', onVisible)
      db.current?.close()
      db.current = null
    }
  }, [reload, fail])

  /** 保存して読み直す。成功したらtrue。 */
  const run = useCallback(async (work: (db: Db) => Promise<unknown>): Promise<boolean> => {
    try {
      await work(db.current!)
      await reload()
      setError(null)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }, [reload, fail])

  const actions = useMemo(() => ({
    setCart(eventId: string, qty: CartQty) {
      const before = current.current!
      const empty = Object.keys(qty).length === 0
      const saleId = before.cart?.eventId === eventId ? before.cart.saleId : newId()
      const cart = empty ? undefined : { saleId, eventId, qty }
      cartVersion.current++
      show({ ...before, cart })
      const write = cart ? db.current!.put('meta', cart, 'cart') : db.current!.delete('meta', 'cart')
      write.catch(fail)
    },
    completeSale: (sale: Sale) => run((d) => saveSale(d, sale)),
    cancelSale: (id: string) => run((d) => cancelSale(d, id, new Date().toISOString())),
    selectEvent: (id: string) => run(async (d) => {
      await d.put('meta', id, 'currentEventId')
      await d.delete('meta', 'cart')
    }),
    saveProduct: (product: Product) => run((d) => d.put('products', product)),
    deleteProduct: (id: string) => run((d) => d.delete('products', id)),
    saveEvent: (event: EventInfo, items: EventItem[]) => run(async (d) => {
      await saveEvent(d, event, items)
      if (!current.current?.currentEventId) await d.put('meta', event.id, 'currentEventId')
    }),
    setShowStock: (event: EventInfo, showStock: boolean) => run((d) => d.put('events', { ...event, showStock })),
    createBackup: (at: string) => exportBackup(db.current!, at),
    markBackup: (at: string) => run((d) => d.put('meta', at, 'lastBackupAt')),
    restore: (backup: Backup) => run(async (d) => {
      await restoreBackup(d, backup)
      const latest = [...backup.events].sort((a, b) => b.date.localeCompare(a.date)).find((e) => !e.hidden)
      if (latest) await d.put('meta', latest.id, 'currentEventId')
      await d.put('meta', backup.exportedAt, 'lastBackupAt')
    }),
    loadSample: () => run(async (d) => {
      const sample = sampleData()
      await restoreBackup(d, sample)
      await d.put('meta', sample.events[0]!.id, 'currentEventId')
    }),
    clearAll: () => run(clearAll),
    /** 接続を確かめてから保存する。失敗したら理由を返す。 */
    async connectSheet(config: SyncConfig): Promise<string | null> {
      try {
        await checkConnection(config)
      } catch (e) {
        return e instanceof Error ? e.message : String(e)
      }
      return (await run((d) => setSyncConfig(d, config))) ? null : '端末に設定を保存できません'
    },
    disconnectSheet: () => run((d) => setSyncConfig(d, undefined)),
    clearError: () => setError(null),
  }), [run, show, fail])

  /** 未送信の会計を古い順に送る。会計の保存とは独立しており、失敗しても会計には影響しない。 */
  const syncNow = useCallback(async () => {
    if (sending.current || !current.current?.syncConfig) return
    sending.current = true
    setSync({ sending: true, error: null })
    let failure: string | null = null
    try {
      while (db.current && current.current?.syncConfig) {
        const { sales, synced, events, syncConfig } = current.current
        const batch = pendingSales(sales, synced).reverse().slice(0, BATCH_SIZE)
        if (batch.length === 0) break
        const confirmed = await sendSales(syncConfig, batch, events)
        const next = await markSynced(db.current, syncConfig, confirmed)
        if (next) show({ ...current.current, synced: next })
        const missing = batch.length - Object.keys(confirmed).length
        if (missing > 0) throw new Error(`${missing}件はシートの状態と一致しません`)
      }
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
    } finally {
      sending.current = false
      setSync({ sending: false, error: failure })
    }
  }, [show])

  const pending = useMemo(() => (data ? pendingSales(data.sales, data.synced).length : 0), [data])
  const connected = data?.syncConfig
  useEffect(() => {
    if (!connected || pending === 0) return
    const onVisible = () => { if (document.visibilityState === 'visible') syncNow() }
    syncNow()
    const timer = setInterval(syncNow, RETRY_MS)
    window.addEventListener('online', syncNow)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', syncNow)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connected?.url, connected?.key, pending, syncNow])

  return { data, error, sync, pending, syncNow, ...actions }
}

/** 最後のバックアップより後に、追加または取消された会計の数。 */
export const unsavedSales = (data: AppData): number =>
  data.sales.filter((s) => !data.lastBackupAt || s.at > data.lastBackupAt || (s.canceledAt ?? '') > data.lastBackupAt).length
