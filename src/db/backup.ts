import type { EventInfo, EventItem, Product, Sale } from '../domain/types'
import { loadAll, type Db } from './db'

const APP = 'teamix-register'
const VERSION = 1

export interface Backup {
  app: typeof APP
  version: number
  exportedAt: string
  products: Product[]
  events: EventInfo[]
  eventItems: EventItem[]
  sales: Sale[]
}

export async function exportBackup(db: Db, at: string): Promise<Backup> {
  const { products, events, eventItems, sales } = await loadAll(db)
  return { app: APP, version: VERSION, exportedAt: at, products, events, eventItems, sales }
}

type Check = (value: unknown) => boolean
const str: Check = (v) => typeof v === 'string'
const bool: Check = (v) => typeof v === 'boolean'
const count: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0
const positive: Check = (v) => count(v) && v !== 0
const kind: Check = (v) => v === 'single' || v === 'sharedSet' || v === 'independentSet'
const optional = (check: Check): Check => (v) => v === undefined || check(v)
const list = (check: Check): Check => (v) => Array.isArray(v) && v.every(check)
const shape = (fields: Record<string, Check>): Check => (v) =>
  typeof v === 'object' && v !== null && Object.entries(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]))

const isImage: Check = (v) => typeof v === 'string' && v.startsWith('data:image/')
const isDate: Check = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v))

const isBackupBody = shape({
  exportedAt: str,
  products: list(shape({
    id: str, name: str, kind, hidden: bool, createdAt: str, image: optional(isImage),
    components: list(shape({ productId: str, qty: positive })),
  })),
  events: list(shape({ id: str, name: str, date: str, showStock: bool, hidden: bool })),
  eventItems: list(shape({ eventId: str, productId: str, price: count, broughtIn: count, sellable: bool })),
  sales: list(shape({
    id: str, eventId: str, at: isDate, total: count, received: count, change: count, canceledAt: optional(str),
    lines: list(shape({
      productId: str, name: str, kind, unitPrice: count, qty: positive,
      components: list(shape({ productId: str, name: str, qty: positive })),
    })),
  })),
})

export function parseBackup(text: string): Backup {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('バックアップファイルを読み取れません')
  }
  const head = data as Partial<Backup> | null
  if (head?.app !== APP || !positive(head.version)) throw new Error('TeaMIX Registerのバックアップではありません')
  if (head.version! > VERSION) throw new Error('新しい版のアプリで作られたファイルです。アプリを更新してください')
  if (!isBackupBody(data)) throw new Error('バックアップの内容が壊れています')
  return data as Backup
}

/** 端末のデータ全体を置き換える。途中で失敗した場合は元のまま。 */
export async function restoreBackup(db: Db, backup: Backup): Promise<void> {
  const names = ['products', 'events', 'eventItems', 'sales', 'meta'] as const
  const tx = db.transaction(names, 'readwrite', { durability: 'strict' })
  const work = names.map((name) => tx.objectStore(name).clear())
  await Promise.all([
    ...work,
    ...backup.products.map((v) => tx.objectStore('products').put(v)),
    ...backup.events.map((v) => tx.objectStore('events').put(v)),
    ...backup.eventItems.map((v) => tx.objectStore('eventItems').put(v)),
    ...backup.sales.map((v) => tx.objectStore('sales').put(v)),
    tx.done,
  ])
}
