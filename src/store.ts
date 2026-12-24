import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { exportBackup, restoreBackup, type Backup } from './db/backup'
import {
  applyCanceled, cancelSale, clearAll, loadAll, markSynced, mergeSales, openDb, patchSyncConfig, removeSample, replaceCatalog, replaceSales, SaleError, saveEvent, saveSale,
  setSyncConfig, type AppData, type Db,
} from './db/db'
import type { CartQty, EventInfo, EventItem, Product, Sale } from './domain/types'
import { shrinkImage } from './image'
import { sampleData } from './sample'
import { buildCatalog, describeChanges, type RawCatalog } from './sync/catalog'
import { singleFlight } from './sync/singleFlight'
import {
  BATCH_SIZE, endDuty, fetchCatalog, fetchCover, fetchSales, hello, holdsDuty, pendingSales, sendSales, startDuty, type SharedInfo, type SyncConfig,
} from './sync/sync'

const RETRY_MS = 60_000

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function newId(): string {
  // randomUUIDはHTTPSでしか使えないため、試用中のHTTP接続用に代替を持つ
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 同じ端末で開いた複数の画面が、担当の開始と終了を同時に進めないようにする。 */
const exclusive = (work: () => Promise<void>): Promise<void> =>
  navigator.locks ? navigator.locks.request('teamix-duty', work) : work()

/** 同期の結果として利用者に見せるもの。 */
export type Review =
  | { kind: 'notice'; text: string; changes?: string[]; warnings?: string[] }
  | { kind: 'errors'; errors: string[] }
  | { kind: 'changes'; changes: string[]; warnings: string[]; raw: RawCatalog; from: SyncConfig }

export type Store = ReturnType<typeof useStore>

export function useStore() {
  const db = useRef<Db | null>(null)
  const current = useRef<AppData | null>(null)
  const cartVersion = useRef(0)
  /** 同じ端末で開いている別の画面へ、変更を知らせる。 */
  const channel = useRef<BroadcastChannel | null>(null)
  const [data, setData] = useState<AppData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sync, setSync] = useState<{ sending: boolean; error: string | null }>({ sending: false, error: null })
  /** 同期、担当交代など、利用者が押した操作の実行中。 */
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<Review | null>(null)

  const show = useCallback((next: AppData) => {
    current.current = next
    setData(next)
  }, [])

  const fail = useCallback((e: unknown) => {
    console.error(e)
    setError(`保存または読み込みに失敗しました（${messageOf(e)}）`)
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
    if (typeof BroadcastChannel === 'function') {
      channel.current = new BroadcastChannel('teamix-register')
      channel.current.onmessage = () => { if (db.current) reload().catch(fail) }
    }
    return () => {
      closed = true
      channel.current?.close()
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
      channel.current?.postMessage('changed')
      setError(null)
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }, [reload, fail])

  const saveInfo = useCallback(async (info: SharedInfo) => {
    await db.current!.put('meta', info, 'shared')
    show({ ...current.current!, shared: info })
  }, [show])

  /** 未送信の会計を古い順に送る。会計の保存とは独立しており、失敗しても会計には影響しない。失敗した理由を返す。 */
  const pushSales = useMemo(() => singleFlight(async (): Promise<string | null> => {
    setSync({ sending: true, error: null })
    let failure: string | null = null
    let checked = false
    try {
      while (db.current && current.current?.syncConfig?.role === 'register') {
        const { sales, synced, events, syncConfig } = current.current
        const batch = pendingSales(sales, synced).reverse().slice(0, BATCH_SIZE)
        // 送るものがなくても、ほかの端末に引き継がれていないか1回は確かめる
        if (batch.length === 0 && (checked || !syncConfig.onDuty)) break
        const { confirmed, canceled, conflicts, info } = batch.length > 0 ? await sendSales(syncConfig, batch, events) : { confirmed: {}, canceled: {}, conflicts: 0, info: (await hello(syncConfig)).info }
        checked = true
        const next = await markSynced(db.current, syncConfig, confirmed)
        if (!next) throw new Error('送信中に接続先が変わりました')
        show({ ...current.current, synced: next })
        await saveInfo(info)
        const canceledCount = Object.keys(canceled).length
        if (canceledCount > 0) {
          await applyCanceled(db.current, syncConfig, canceled)
          await reload()
        }
        const now = current.current.syncConfig
        if (now?.onDuty && now.duty === syncConfig.duty && info.holder?.device !== syncConfig.device) {
          await patchSyncConfig(db.current, syncConfig, { onDuty: false })
          await reload()
          setReview({ kind: 'notice', text: `会計担当が${info.holder ? `${info.holder.name}さん` : '不在'}に変わったため、この端末の会計を止めました。まだ送っていない会計があれば、続けてシートに送ります。` })
        }
        if (conflicts > 0) throw new Error(`${conflicts}件は、シートにある同じ会計と内容が違います。「設定」で接続を解除すると、端末だけで会計を続けられます。シートの内容に合わせるには、バックアップを書き出し、接続を解除して全データを削除してから、つなぎ直してください`)
        const missing = batch.length - Object.keys(confirmed).length - canceledCount
        if (missing > 0) throw new Error(`${missing}件はシートの状態と一致しません`)
      }
    } catch (e) {
      failure = messageOf(e)
    }
    setSync({ sending: false, error: failure })
    return failure
  }), [show, saveInfo, reload])

  /** 未送信がなくなるまで送る。残っていれば理由を付けて失敗にする。 */
  const pushAll = useCallback(async (title: string) => {
    const failure = await pushSales()
    const left = pendingSales(current.current!.sales, current.current!.synced).length
    if (failure || left > 0) throw new Error(`${title}${failure ?? `未送信の会計が${left}件あります`}。会計は端末に残っており、自動でも送り直します。`)
  }, [pushSales])

  /** 検査済みの一覧を表紙ごと保存する。取れない表紙は警告にする。 */
  const applyRaw = useCallback(async (raw: RawCatalog, config: SyncConfig): Promise<{ errors: string[]; warnings: string[] }> => {
    const images = new Map<string, { image: string; coverKey: string }>()
    const failed: string[] = []
    for (const task of buildCatalog(raw, current.current!).covers) {
      try {
        images.set(task.productId, { image: await shrinkImage(await fetchCover(config, task.fileId)), coverKey: task.coverKey })
      } catch (e) {
        failed.push(`「${task.name}」の表紙を読み込めません（${messageOf(e)}）`)
      }
    }
    // 表紙の取得中に会計が増えていることがあるので、最新の売上で検査し直す
    const built = buildCatalog(raw, current.current!)
    if (built.errors.length > 0) return { errors: built.errors, warnings: [] }
    const products = built.catalog.products.map((p) => ({ ...p, ...images.get(p.id) }))
    await replaceCatalog(db.current!, config, { ...built.catalog, products })
    await reload()
    return { errors: [], warnings: [...built.warnings, ...failed] }
  }, [reload])

  /** 閲覧の端末を、シートの最新の状況に合わせる。 */
  const refreshViewer = useMemo(() => singleFlight(async (): Promise<string | null> => {
    const config = current.current?.syncConfig
    if (config?.role !== 'viewer') return null
    setSync({ sending: true, error: null })
    let failure: string | null = null
    try {
      const [{ sales, info }, raw] = await Promise.all([fetchSales(config), fetchCatalog(config)])
      if (current.current?.syncConfig?.key === config.key) {
        await replaceSales(db.current!, config, sales)
        await reload()
        await saveInfo(info)
        const { errors } = await applyRaw(raw, config)
        if (errors.length > 0) failure = '頒布物の一覧に誤りがあるため、商品は前回の内容です'
      }
    } catch (e) {
      failure = messageOf(e)
    }
    setSync({ sending: false, error: failure })
    return failure
  }), [reload, saveInfo, applyRaw])

  /** 利用者が押した操作を1つずつ実行し、失敗を知らせる。 */
  const once = useCallback(async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (e) {
      setReview({ kind: 'notice', text: messageOf(e) })
    } finally {
      setBusy(false)
    }
  }, [])

  /** 「同期する」ボタン。売上を送った後、頒布物の変更を確かめる。 */
  const syncNow = useCallback(() => once(async () => {
    const config = current.current?.syncConfig
    if (!config) return
    if (config.role === 'viewer') {
      const failure = await refreshViewer()
      if (failure) setReview({ kind: 'notice', text: failure })
      return
    }
    await pushAll('売上を送信できませんでした。')
    if (current.current?.cart) return setReview({ kind: 'notice', text: '売上を同期しました。会計の入力中なので、頒布物は読み込んでいません。' })
    const raw = await fetchCatalog(config)
    const built = buildCatalog(raw, current.current!)
    if (built.errors.length > 0) return setReview({ kind: 'errors', errors: built.errors })
    const changes = describeChanges(current.current!, built.catalog)
    changes.push(...built.covers.map((c) => `「${c.name}」の表紙を読み込む`))
    setReview(changes.length > 0
      ? { kind: 'changes', changes, warnings: built.warnings, raw, from: config }
      : { kind: 'notice', text: '売上も頒布物も最新です。', warnings: built.warnings })
  }), [once, pushAll, refreshViewer])

  const applyReview = useCallback((raw: RawCatalog, from: SyncConfig) => once(async () => {
    if (current.current?.cart) throw new Error('会計の入力中は反映できません。会計を終えてから、もう一度同期してください。')
    const { errors, warnings } = await applyRaw(raw, from)
    setReview(errors.length > 0 ? { kind: 'errors', errors } : { kind: 'notice', text: '頒布物を反映しました。', warnings })
  }), [once, applyRaw])

  /** 売上、残数、頒布物をシートの最新に合わせてから、会計を始める。どれかに失敗したら始めない。 */
  const startRegister = useCallback((force = false) => once(() => exclusive(async () => {
    // 待っている間に、別の画面で始まっていることがある
    await reload()
    if (current.current?.syncConfig?.onDuty) return
    await pushAll('会計を始められません。')
    const config = current.current!.syncConfig!
    // 始められなかったときは、この操作で得た担当だけを外す
    const duty = newId()
    try {
      const { sales, info } = await startDuty(config, force, duty)
      await saveInfo(info)
      if (!sales) return
      await mergeSales(db.current!, config, sales)
      await reload()
      const raw = await fetchCatalog(config)
      const before = current.current!
      const { errors, warnings } = await applyRaw(raw, config)
      if (errors.length > 0) {
        await saveInfo(await endDuty(config, duty))
        return setReview({ kind: 'errors', errors })
      }
      await patchSyncConfig(db.current!, config, { onDuty: true, duty: info.holder?.duty })
      await reload()
      const changes = describeChanges(before, current.current!)
      if (changes.length + warnings.length > 0) setReview({ kind: 'notice', text: '会計を始めました。頒布物を最新の内容に更新しています。', changes, warnings })
    } catch (e) {
      await endDuty(config, duty).then(saveInfo).catch(() => {})
      throw new Error(`会計を始められませんでした。${messageOf(e)}`)
    }
  })), [once, pushAll, saveInfo, reload, applyRaw])

  const endRegister = useCallback(() => once(() => exclusive(async () => {
    await reload()
    if (current.current?.cart) throw new Error('会計の入力中は終えられません。')
    await pushAll('未送信の会計があるため、終えられません。')
    const config = current.current!.syncConfig!
    if (config.onDuty) {
      // 終える間に新しい会計が入らないよう、先に端末側を止める
      await patchSyncConfig(db.current!, config, { onDuty: false })
      await reload()
      // ここで失敗しても、交代済みかもしれないので会計は再開しない
      await pushAll('この端末の会計は止めましたが、送っていない会計があります。通信できる場所で、もう一度「会計を終える」を押してください。')
    } else if (!holdsDuty(config, current.current!.shared)) return
    try {
      await saveInfo(await endDuty(config, config.onDuty ? config.duty : current.current!.shared?.holder?.duty))
    } catch (e) {
      // シート側では終わっているかもしれないので、会計は再開しない
      throw new Error(`会計を終えた確認が取れません（${messageOf(e)}）。この端末の会計は止めました。通信できる場所で、もう一度「会計を終える」を押してください。`)
    }
  })), [once, pushAll, saveInfo, reload])

  /** 接続を確かめてから保存する。失敗したら理由を返す。 */
  const connectSheet = useCallback(async (url: string, key: string): Promise<string | null> => {
    try {
      const { member: { name, role }, info } = await hello({ url, key })
      await removeSample(db.current!)
      await setSyncConfig(db.current!, { url, key, name, role, device: newId(), onDuty: false, book: info.book })
      return await run(async () => {}) ? null : '端末に設定を保存できません'
    } catch (e) {
      return messageOf(e)
    }
  }, [run])

  /** 接続を解除する。閲覧の端末は、控えていた共有データも消す。 */
  const disconnectSheet = useCallback(async (): Promise<boolean> => {
    const config = current.current?.syncConfig
    if (config?.onDuty) await endDuty(config, config.duty).catch(() => {})
    return run(async (d) => {
      if (config?.role === 'viewer') await clearAll(d)
      await setSyncConfig(d, undefined)
    })
  }, [run])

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
    async completeSale(sale: Sale): Promise<boolean> {
      try {
        await saveSale(db.current!, sale)
      } catch (e) {
        const cart = current.current?.cart
        await reload().catch(fail)
        setError(`会計は保存されていません。${messageOf(e)}`)
        if (e instanceof SaleError && e.newId && cart) {
          const next = { ...cart, saleId: newId() }
          cartVersion.current++
          show({ ...current.current!, cart: next })
          await db.current!.put('meta', next, 'cart').catch(fail)
        }
        return false
      }
      return run(async () => {})
    },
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
    showError: (text: string) => setError(text),
    clearError: () => setError(null),
    closeReview: () => setReview(null),
  }), [run, reload, show, fail])

  const config = data?.syncConfig
  const pending = useMemo(() => (data?.syncConfig?.role === 'register' ? pendingSales(data.sales, data.synced).length : 0), [data])
  const viewer = config?.role === 'viewer'
  useEffect(() => {
    if (!config || (!viewer && !config.onDuty && pending === 0)) return
    const work = () => { if (document.visibilityState === 'visible') void (viewer ? refreshViewer() : pushSales()) }
    work()
    const timer = setInterval(work, RETRY_MS)
    window.addEventListener('online', work)
    document.addEventListener('visibilitychange', work)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', work)
      document.removeEventListener('visibilitychange', work)
    }
  }, [config?.url, config?.key, config?.onDuty, viewer, pending, pushSales, refreshViewer])

  return {
    data, error, sync, pending, busy, review, syncNow, applyReview, startRegister, endRegister, connectSheet, disconnectSheet, ...actions,
  }
}

/** この端末で会計と取消ができるか。シートに接続していなければ、いつでもできる。 */
export const canSell = (data: AppData): boolean => !data.syncConfig || data.syncConfig.onDuty

/** 最後のバックアップより後に、追加または取消された会計の数。 */
export const unsavedSales = (data: AppData): number =>
  data.sales.filter((s) => !data.lastBackupAt || s.at > data.lastBackupAt || (s.canceledAt ?? '') > data.lastBackupAt).length
