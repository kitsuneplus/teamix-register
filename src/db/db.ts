import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Cart, EventInfo, EventItem, Product, Sale } from '../domain/types'

interface Schema extends DBSchema {
  products: { key: string; value: Product }
  events: { key: string; value: EventInfo }
  eventItems: { key: [string, string]; value: EventItem }
  sales: { key: string; value: Sale }
  /** cart / currentEventId / lastBackupAt */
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
  const [products, events, eventItems, sales, cart, currentEventId, lastBackupAt] = await Promise.all([
    tx.objectStore('products').getAll(),
    tx.objectStore('events').getAll(),
    tx.objectStore('eventItems').getAll(),
    tx.objectStore('sales').getAll(),
    meta.get('cart'),
    meta.get('currentEventId'),
    meta.get('lastBackupAt'),
  ])
  return {
    products: products.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    events: events.sort((a, b) => b.date.localeCompare(a.date)),
    eventItems,
    sales: sales.sort((a, b) => b.at.localeCompare(a.at)),
    cart: cart as Cart | undefined,
    currentEventId: currentEventId as string | undefined,
    lastBackupAt: lastBackupAt as string | undefined,
  }
}

/** 会計の追加とカートの消去を一括で行う。同じ会計IDが既にあれば上書きしない。 */
export async function saveSale(db: Db, sale: Sale): Promise<void> {
  const tx = db.transaction(['sales', 'meta'], 'readwrite', { durability: 'strict' })
  const sales = tx.objectStore('sales')
  if (!(await sales.get(sale.id))) await sales.add(sale)
  await tx.objectStore('meta').delete('cart')
  await tx.done
}

export async function cancelSale(db: Db, id: string, at: string): Promise<void> {
  const tx = db.transaction('sales', 'readwrite', { durability: 'strict' })
  const sale = await tx.store.get(id)
  if (sale && !sale.canceledAt) await tx.store.put({ ...sale, canceledAt: at })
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

export async function clearAll(db: Db): Promise<void> {
  const names = ['products', 'events', 'eventItems', 'sales', 'meta'] as const
  const tx = db.transaction(names, 'readwrite')
  await Promise.all(names.map((name) => tx.objectStore(name).clear()))
  await tx.done
}
