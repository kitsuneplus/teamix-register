import { buildSale } from '../domain/calc'
import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Cart, EventInfo, EventItem, Product, Sale } from '../domain/types'
import type { Catalog } from '../sync/catalog'
import { pendingSales, stateOf, type SharedInfo, type SyncConfig, type Synced } from '../sync/sync'

interface Schema extends DBSchema {
  products: { key: string; value: Product }
  events: { key: string; value: EventInfo }
  eventItems: { key: [string, string]; value: EventItem }
  sales: { key: string; value: Sale }
  /** cart / currentEventId / lastBackupAt / syncConfig / synced / shared / book（最後につないだ共有シート） */
  meta: { key: string; value: unknown }
}

export type Db = IDBPDatabase<Schema>

export interface AppData {
  products: Product[]
  events: EventInfo[]
  eventItems: EventItem[]
  sales: Sale[]
  cart?: Cart
  currentEventId?: string
  lastBackupAt?: string
  syncConfig?: SyncConfig
  synced: Synced
  /** 最後に通信したときの、共有シートの状況。 */
  shared?: SharedInfo
  /** 最後につないだ共有シート。 */
  book?: string
}

export const openDb = (name = 'teamix-register'): Promise<Db> =>
  openDB<Schema>(name, 1, {
    upgrade(db) {
      db.createObjectStore('products', { keyPath: 'id' })
      db.createObjectStore('events', { keyPath: 'id' })
      db.createObjectStore('eventItems', { keyPath: ['eventId', 'productId'] })
      db.createObjectStore('sales', { keyPath: 'id' })
      db.createObjectStore('meta')
    },
  })

export async function loadAll(db: Db): Promise<AppData> {
  const tx = db.transaction(['products', 'events', 'eventItems', 'sales', 'meta'])
  const meta = tx.objectStore('meta')
  const [products, events, eventItems, sales, cart, currentEventId, lastBackupAt, syncConfig, synced, shared, book] = await Promise.all([
    tx.objectStore('products').getAll(),
    tx.objectStore('events').getAll(),
    tx.objectStore('eventItems').getAll(),
    tx.objectStore('sales').getAll(),
    meta.get('cart'),
    meta.get('currentEventId'),
    meta.get('lastBackupAt'),
    meta.get('syncConfig'),
    meta.get('synced'),
    meta.get('shared'),
    meta.get('book'),
  ])
  return {
    products: products.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    events: events.sort((a, b) => b.date.localeCompare(a.date)),
    eventItems,
    sales: sales.sort((a, b) => b.at.localeCompare(a.at)),
    cart: cart as Cart | undefined,
    currentEventId: currentEventId as string | undefined,
    lastBackupAt: lastBackupAt as string | undefined,
    syncConfig: syncConfig as SyncConfig | undefined,
    synced: (synced as Synced | undefined) ?? {},
    shared: shared as SharedInfo | undefined,
    book: book as string | undefined,
  }
}

/** 会計を保存できない理由。newIdがtrueなら、会計IDを付け直せば続けられる。 */
export class SaleError extends Error {
  constructor(message: string, readonly newId = false) { super(message) }
}

/** 閲覧の端末は売上を変えられない。画面の表示が古くても、保存の直前に確かめる。 */
function assertCanSell(config: unknown): void {
  if ((config as SyncConfig | undefined)?.role === 'viewer') throw new SaleError('閲覧の端末では会計できません')
}

/** 通信中に接続先が変わっていたら、古い接続の結果を保存しない。 */
function assertSame(now: unknown, config: SyncConfig): void {
  const c = now as SyncConfig | undefined
  if (c?.url !== config.url || c.key !== config.key || c.device !== config.device) throw new Error('接続先が変わりました')
}

const contentOf = (sale: Sale) => JSON.stringify([sale.eventId, sale.total, sale.received, sale.lines])

/**
 * 会計の追加とカートの消去を一括で行う。
 * 同じ会計の再保存は成功とみなすが、内容が違えば失敗にする。
 * 別の画面で売れた分も含めるため、在庫と価格を保存の直前に確かめ直す。
 */
export async function saveSale(db: Db, sale: Sale): Promise<void> {
  const tx = db.transaction(['products', 'eventItems', 'sales', 'meta'], 'readwrite', { durability: 'strict' })
  try {
    const store = tx.objectStore('sales')
    const saved = await store.get(sale.id)
    if (saved) {
      if (contentOf(saved) !== contentOf(sale)) throw new SaleError('この会計は、別の画面ですでに確定されています。売上を確認してから、もう一度確定してください', true)
    } else {
      assertCanSell(await tx.objectStore('meta').get('syncConfig'))
      const [products, items, sales] = await Promise.all([tx.objectStore('products').getAll(), tx.objectStore('eventItems').getAll(), store.getAll()])
      const cart = Object.fromEntries(sale.lines.map((l) => [l.productId, l.qty]))
      const latest = buildSale({ eventId: sale.eventId, products, items, sales }, cart, Number.MAX_SAFE_INTEGER, sale.id, sale.at)
      if (JSON.stringify(latest.lines) !== JSON.stringify(sale.lines)) throw new SaleError('商品や価格が変わりました。金額を確認して、もう一度確定してください')
      await store.add(sale)
    }
    await tx.objectStore('meta').delete('cart')
    await tx.done
  } catch (e) {
    // 途中まで書いた内容を残さない。取消済みのtx.doneの失敗は、元の理由を優先して無視する
    tx.done.catch(() => {})
    try { tx.abort() } catch { /* すでに終わっている */ }
    throw e
  }
}

export async function cancelSale(db: Db, id: string, at: string): Promise<void> {
  const tx = db.transaction(['sales', 'meta'], 'readwrite', { durability: 'strict' })
  assertCanSell(await tx.objectStore('meta').get('syncConfig'))
  const store = tx.objectStore('sales')
  const sale = await store.get(id)
  if (sale && !sale.canceledAt) await store.put({ ...sale, canceledAt: at })
  await tx.done
}

/** イベントと、その取扱商品をまとめて置き換える。 */
export async function saveEvent(db: Db, event: EventInfo, items: EventItem[]): Promise<void> {
  const tx = db.transaction(['events', 'eventItems'], 'readwrite')
  const store = tx.objectStore('eventItems')
  await tx.objectStore('events').put(event)
  for (const key of await store.getAllKeys()) if (key[0] === event.id) await store.delete(key)
  for (const item of items) await store.put(item)
  await tx.done
}

export interface Contents { products: Product[]; events: EventInfo[]; eventItems: EventItem[]; sales: Sale[]; book?: string }

/** 端末のデータ全体を置き換える。途中で失敗した場合は元のまま。シートとの接続設定だけは残す（次の同期でシートの売上を取り込む）。 */
export async function replaceAll(db: Db, next: Contents): Promise<void> {
  const names = ['products', 'events', 'eventItems', 'sales', 'meta'] as const
  const tx = db.transaction(names, 'readwrite', { durability: 'strict' })
  const meta = tx.objectStore('meta')
  const syncConfig = (await meta.get('syncConfig')) as SyncConfig | undefined
  // シートに届いていない会計を失わせない
  if (syncConfig?.role === 'register' && pendingSales(await tx.objectStore('sales').getAll(), ((await meta.get('synced')) as Synced | undefined) ?? {}).length > 0) throw new Error('まだシートに送っていない会計があります。先に「同期する」を押してください')
  // 復元した会計が、つないでいるシートへ送られるのを防ぐ
  if (syncConfig && next.sales.length + next.products.length > 0) throw new Error('共有シートに接続中は復元できません。先に接続を解除してください')
  const book = syncConfig ? await meta.get('book') : next.book
  await Promise.all([
    ...names.map((name) => tx.objectStore(name).clear()),
    ...next.products.map((v) => tx.objectStore('products').add(v)),
    ...next.events.map((v) => tx.objectStore('events').add(v)),
    ...next.eventItems.map((v) => tx.objectStore('eventItems').add(v)),
    ...next.sales.map((v) => tx.objectStore('sales').add(v)),
    ...(syncConfig ? [meta.put(syncConfig, 'syncConfig')] : []),
    ...(book ? [meta.put(book, 'book')] : []),
    tx.done,
  ])
}

export const clearAll = (db: Db) => replaceAll(db, { products: [], events: [], eventItems: [], sales: [] })

/** 接続先を保存する。会計は改めてすべて送る（シート側で重複を防ぐ）。会計の記録を消したり、別のシートへ混ぜたりする接続は断る。 */
export async function setSyncConfig(db: Db, config: SyncConfig | undefined): Promise<void> {
  const tx = db.transaction(['products', 'events', 'sales', 'meta'], 'readwrite')
  const meta = tx.objectStore('meta')
  if (config) {
    const book = await meta.get('book')
    const registered = await tx.objectStore('products').count() + await tx.objectStore('events').count()
    if (await tx.objectStore('sales').count() > 0) {
      const how = '使うには、バックアップを書き出してから全データを削除してください'
      if (config.role === 'viewer') throw new Error(`この端末には会計の記録があります。閲覧で${how}`)
      // 端末だけで登録した商品とシートの商品はIDが違い、残数や集計を引き継げない
      if (book !== config.book) throw new Error(`この端末には、別の共有シートの会計か、つなぐ前の会計が残っています。この接続コードを${how}`)
    }
    if (config.role === 'viewer' && registered > 0) throw new Error('この端末には商品やイベントが登録されています。閲覧で使うと消えるため、バックアップを書き出してから全データを削除してください')
    await meta.put(config, 'syncConfig')
    await meta.put(config.book, 'book')
  } else await meta.delete('syncConfig')
  await meta.delete('synced')
  await meta.delete('shared')
  await tx.done
}

/** シートの売上を取り込む。端末だけにある会計と、端末での取消は残す。売上が変わったらtrue。 */
export async function mergeSales(db: Db, config: SyncConfig, sales: Sale[]): Promise<boolean> {
  const tx = db.transaction(['sales', 'meta'], 'readwrite', { durability: 'strict' })
  const meta = tx.objectStore('meta')
  assertSame(await meta.get('syncConfig'), config)
  const store = tx.objectStore('sales')
  const locals = new Map((await store.getAll()).map((s) => [s.id, s]))
  const synced = { ...((await meta.get('synced')) as Synced | undefined) }
  let changed = false
  for (const sale of sales) {
    const local = locals.get(sale.id)
    // 内容が食い違う会計は上書きせず、送信時の知らせに任せる
    if (local && contentOf(local) !== contentOf(sale)) continue
    if (!local || (sale.canceledAt && local.canceledAt !== sale.canceledAt)) {
      await store.put(sale)
      changed = true
    }
    if (synced[sale.id] !== stateOf(sale)) {
      synced[sale.id] = stateOf(sale)
      changed = true
    }
  }
  if (changed) await meta.put(synced, 'synced')
  await tx.done
  return changed
}

/** ほかの端末での取消を取り込む。 */
export async function applyCanceled(db: Db, config: SyncConfig, canceled: Record<string, string>): Promise<void> {
  const tx = db.transaction(['sales', 'meta'], 'readwrite', { durability: 'strict' })
  const [store, meta] = [tx.objectStore('sales'), tx.objectStore('meta')]
  const now = (await meta.get('syncConfig')) as SyncConfig | undefined
  if (now?.url !== config.url || now.key !== config.key) throw new Error('接続先が変わりました')
  const synced = { ...((await meta.get('synced')) as Synced | undefined) }
  for (const [id, at] of Object.entries(canceled)) {
    const sale = await store.get(id)
    if (!sale) continue
    await store.put({ ...sale, canceledAt: at })
    synced[id] = at
  }
  await meta.put(synced, 'synced')
  await tx.done
}

/** 閲覧用。端末の売上をシートの内容に置き換える。 */
export async function replaceSales(db: Db, config: SyncConfig, sales: Sale[]): Promise<void> {
  const tx = db.transaction(['sales', 'meta'], 'readwrite')
  assertSame(await tx.objectStore('meta').get('syncConfig'), config)
  const store = tx.objectStore('sales')
  await Promise.all([store.clear(), ...sales.map((s) => store.put(s)), tx.done])
}

/** 商品とイベントだけを置き換える。売上には触れない。 */
export async function replaceCatalog(db: Db, config: SyncConfig, next: Catalog): Promise<void> {
  const tx = db.transaction(['products', 'events', 'eventItems', 'meta'], 'readwrite', { durability: 'strict' })
  const meta = tx.objectStore('meta')
  const now = await meta.get('syncConfig')
  assertSame(now, config)
  if ((now as SyncConfig).role === 'register' && await meta.get('cart')) throw new Error('会計の入力中は反映できません。入力中の会計を確定するか空にしてから、もう一度同期してください')
  const eventId = await meta.get('currentEventId')
  const shown = next.events.filter((e) => !e.hidden).sort((a, b) => b.date.localeCompare(a.date))
  await Promise.all([
    tx.objectStore('products').clear(), tx.objectStore('events').clear(), tx.objectStore('eventItems').clear(),
    ...next.products.map((v) => tx.objectStore('products').put(v)),
    ...next.events.map((v) => tx.objectStore('events').put(v)),
    ...next.eventItems.map((v) => tx.objectStore('eventItems').put(v)),
    ...(shown[0] && !shown.some((e) => e.id === eventId) ? [meta.put(shown[0].id, 'currentEventId')] : []),
    tx.done,
  ])
}

/** 操作確認用の架空データを、共有シートに送らないよう取り除く。 */
export async function removeSample(db: Db): Promise<void> {
  const tx = db.transaction(['products', 'events', 'eventItems', 'sales', 'meta'], 'readwrite')
  const sample = (id: string) => id.startsWith('sample-')
  for (const p of await tx.objectStore('products').getAll()) if (sample(p.id)) await tx.objectStore('products').delete(p.id)
  for (const e of await tx.objectStore('events').getAll()) if (sample(e.id)) await tx.objectStore('events').delete(e.id)
  for (const i of await tx.objectStore('eventItems').getAll()) if (sample(i.eventId)) await tx.objectStore('eventItems').delete([i.eventId, i.productId])
  for (const s of await tx.objectStore('sales').getAll()) if (sample(s.eventId)) await tx.objectStore('sales').delete(s.id)
  const meta = tx.objectStore('meta')
  if (sample(((await meta.get('currentEventId')) as string | undefined) ?? '')) await meta.delete('currentEventId')
  if (sample(((await meta.get('cart')) as Cart | undefined)?.eventId ?? '')) await meta.delete('cart')
  await tx.done
}

/** シートで確認できた会計を記録する。送信中に接続先が変わっていたら何もしない。 */
export async function markSynced(db: Db, config: SyncConfig, confirmed: Synced): Promise<Synced | null> {
  const tx = db.transaction('meta', 'readwrite')
  const now = (await tx.store.get('syncConfig')) as SyncConfig | undefined
  if (now?.url !== config.url || now.key !== config.key) {
    await tx.done
    return null
  }
  const synced = { ...((await tx.store.get('synced')) as Synced | undefined), ...confirmed }
  await tx.store.put(synced, 'synced')
  await tx.done
  return synced
}
