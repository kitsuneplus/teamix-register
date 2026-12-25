import type { EventInfo, EventItem, Product, Sale } from '../domain/types'
import { loadAll, replaceAll, type Db } from './db'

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
  /** 会計を記録した共有シートのID。別のシートへ混ぜないために控える。 */
  book?: string
}

export async function exportBackup(db: Db, at: string): Promise<Backup> {
  const { products, events, eventItems, sales, book } = await loadAll(db)
  return { app: APP, version: VERSION, exportedAt: at, products, events, eventItems, sales, book }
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

const isSaleShape = shape({
  id: str, eventId: str, at: isDate, total: count, received: count, change: count, canceledAt: optional(isDate), by: optional(str),
  lines: list(shape({
    productId: str, name: str, kind, unitPrice: count, qty: positive,
    components: list(shape({ productId: str, name: str, qty: positive })),
  })),
})

/** 型に加えて、明細、合計、預かり、釣り銭のつじつまも確かめる。 */
export const isSale: Check = (v) => {
  if (!isSaleShape(v)) return false
  const sale = v as Sale
  return sale.lines.length > 0
    && sale.total === sale.lines.reduce((sum, l) => sum + l.unitPrice * l.qty, 0)
    && sale.change === sale.received - sale.total
}

const isBackupBody = shape({
  exportedAt: str, book: optional(str),
  products: list(shape({
    id: str, name: str, kind, hidden: bool, createdAt: str, image: optional(isImage),
    components: list(shape({ productId: str, qty: positive })),
  })),
  events: list(shape({ id: str, name: str, date: str, showStock: bool, hidden: bool })),
  eventItems: list(shape({ eventId: str, productId: str, price: count, broughtIn: count, sellable: bool })),
  sales: list(isSale),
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
  const backup = data as Backup
  const unique = (ids: string[]) => new Set(ids).size === ids.length
  if (![
    backup.products.map((p) => p.id), backup.events.map((e) => e.id), backup.sales.map((s) => s.id),
    backup.eventItems.map((i) => JSON.stringify([i.eventId, i.productId])),
  ].every(unique)) throw new Error('バックアップの内容に重複があります')
  // 一覧から外れた商品（hidden）と過去の会計は、集計用の控えなので参照先がなくてもよい
  const has = (id: string) => backup.products.some((p) => p.id === id)
  if (!backup.eventItems.every((i) => has(i.productId) && backup.events.some((e) => e.id === i.eventId))
    || !backup.products.every((p) => p.hidden || p.components.every((c) => has(c.productId)))) throw new Error('バックアップの商品かイベントが不足しています')
  return backup
}

export const restoreBackup = (db: Db, backup: Backup): Promise<void> => replaceAll(db, backup)
