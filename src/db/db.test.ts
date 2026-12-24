import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Sale } from '../domain/types'
import { exportBackup, parseBackup, restoreBackup } from './backup'
import { cancelSale, clearAll, loadAll, markSynced, openDb, saveSale, setSyncConfig, type Db } from './db'

const sale = (id: string): Sale => ({
  id, eventId: 'e', at: '2026-12-29T03:00:00.000Z', total: 500, received: 1000, change: 500,
  lines: [{ productId: 'a', name: 'A', kind: 'single', unitPrice: 500, qty: 1, components: [] }],
})

let n = 0
let db: Db
beforeEach(async () => {
  db = await openDb(`test-${n++}`)
  await db.put('products', {
    id: 'a', name: 'A', kind: 'single', components: [], hidden: false,
    image: 'data:image/jpeg;base64,AAAA', createdAt: '2026-12-01T00:00:00.000Z',
  })
  await db.put('events', { id: 'e', name: 'C109', date: '2026-12-29', showStock: true, hidden: false })
  await db.put('eventItems', { eventId: 'e', productId: 'a', price: 500, broughtIn: 10, sellable: true })
})

describe('会計の保存', () => {
  it('同じ会計IDを同時に2回保存しても1件で、カートは消える', async () => {
    await db.put('meta', { saleId: 's1', eventId: 'e', qty: { a: 1 } }, 'cart')
    await Promise.all([saveSale(db, sale('s1')), saveSale(db, sale('s1'))])
    const data = await loadAll(db)
    expect(data.sales).toHaveLength(1)
    expect(data.cart).toBeUndefined()
  })
  it('再保存で取消済みの会計を復活させない', async () => {
    await saveSale(db, sale('s1'))
    await cancelSale(db, 's1', 't1')
    await saveSale(db, sale('s1'))
    expect((await loadAll(db)).sales[0]?.canceledAt).toBe('t1')
  })
  it('2回取り消しても最初の取消日時を保つ', async () => {
    await saveSale(db, sale('s1'))
    await cancelSale(db, 's1', 't1')
    await cancelSale(db, 's1', 't2')
    expect((await loadAll(db)).sales[0]?.canceledAt).toBe('t1')
  })
})

describe('シートとの接続', () => {
  const config = { url: 'u', key: 'ひみつ' }
  it('秘密キーをバックアップに含めず、復元と全削除では接続を保つ', async () => {
    await setSyncConfig(db, config)
    await markSynced(db, config, { s1: 'active' })
    const backup = await exportBackup(db, 't')
    expect(JSON.stringify(backup)).not.toContain('ひみつ')
    await restoreBackup(db, backup)
    expect(await loadAll(db)).toMatchObject({ syncConfig: config, synced: {} })
    await clearAll(db)
    expect(await loadAll(db)).toMatchObject({ syncConfig: config, products: [] })
  })
  it('送信中に接続先が変わったら、送信済みにしない', async () => {
    await setSyncConfig(db, { url: '別', key: 'k' })
    expect(await markSynced(db, config, { s1: 'active' })).toBeNull()
    expect((await loadAll(db)).synced).toEqual({})
  })
})

describe('バックアップ', () => {
  it('書き出して復元すると画像と売上を含めて一致する', async () => {
    await saveSale(db, sale('s1'))
    await saveSale(db, sale('s2'))
    await cancelSale(db, 's2', 't')
    const before = await loadAll(db)
    const text = JSON.stringify(await exportBackup(db, 't'))
    const other = await openDb(`test-${n++}`)
    await saveSale(other, sale('消える会計'))
    await restoreBackup(other, parseBackup(text))
    const after = await loadAll(other)
    for (const key of ['products', 'events', 'eventItems', 'sales'] as const) expect(after[key]).toEqual(before[key])
  })
  it('壊れたファイルや別形式を拒否する', async () => {
    const good = await exportBackup(db, 't')
    expect(() => parseBackup('{')).toThrow('バックアップ')
    expect(() => parseBackup('null')).toThrow('バックアップ')
    expect(() => parseBackup(JSON.stringify({ ...good, app: 'x' }))).toThrow('バックアップ')
    expect(() => parseBackup(JSON.stringify({ ...good, version: 99 }))).toThrow('新しい')
    expect(() => parseBackup(JSON.stringify({ ...good, sales: undefined }))).toThrow('バックアップ')
    expect(() => parseBackup(JSON.stringify({ ...good, sales: [{ id: 's' }] }))).toThrow('バックアップ')
    expect(() => parseBackup(JSON.stringify({ ...good, eventItems: [{ ...good.eventItems[0], price: '500' }] }))).toThrow('バックアップ')
  })
})
