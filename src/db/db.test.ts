import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Sale } from '../domain/types'
import { exportBackup, parseBackup, restoreBackup } from './backup'
import type { SyncConfig } from '../sync/sync'
import {
  applyCanceled, cancelSale, clearAll, loadAll, markSynced, mergeSales, openDb, patchSyncConfig, removeSample, replaceCatalog, replaceSales, saveSale, setSyncConfig, type Db,
} from './db'
import { sampleData } from '../sample'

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
  it('同じ会計IDで内容が違えば、保存済みと見せずに失敗し、カートを残す', async () => {
    await saveSale(db, sale('s1'))
    await db.put('meta', { saleId: 's1', eventId: 'e', qty: { a: 2 } }, 'cart')
    const other = { ...sale('s1'), total: 1000, change: 0, lines: [{ ...sale('s1').lines[0]!, qty: 2 }] }
    await expect(saveSale(db, other)).rejects.toThrow('別の画面')
    const data = await loadAll(db)
    expect(data.sales.map((s) => s.total)).toEqual([500])
    expect(data.cart?.qty).toEqual({ a: 2 })
  })
  it('別の画面で売れた分も含めて、保存の直前に在庫と価格を確かめる', async () => {
    await db.put('eventItems', { eventId: 'e', productId: 'a', price: 500, broughtIn: 1, sellable: true })
    const results = await Promise.allSettled([saveSale(db, sale('s1')), saveSale(db, sale('s2'))])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    expect((await loadAll(db)).sales).toHaveLength(1)
    await db.put('eventItems', { eventId: 'e', productId: 'a', price: 600, broughtIn: 9, sellable: true })
    await expect(saveSale(db, sale('s3'))).rejects.toThrow('変わりました')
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
  const config: SyncConfig = { url: 'u', key: 'ひみつ', name: '店主', role: 'register', device: 'd', onDuty: true }
  const offDuty = { ...config, onDuty: false }
  it('秘密キーをバックアップに含めず、復元と全削除では接続を保つ', async () => {
    await setSyncConfig(db, offDuty)
    await markSynced(db, config, { s1: 'active' })
    const backup = await exportBackup(db, 't')
    expect(JSON.stringify(backup)).not.toContain('ひみつ')
    await restoreBackup(db, backup)
    expect(await loadAll(db)).toMatchObject({ syncConfig: offDuty, synced: {} })
    await clearAll(db)
    expect(await loadAll(db)).toMatchObject({ syncConfig: offDuty, products: [] })
  })
  it('送信中に接続先が変わったら、送信済みにしない', async () => {
    await setSyncConfig(db, { ...config, url: '別' })
    expect(await markSynced(db, config, { s1: 'active' })).toBeNull()
    expect((await loadAll(db)).synced).toEqual({})
  })
  it('会計担当でなければ、会計も取消も保存しない', async () => {
    await saveSale(db, sale('s1'))
    await setSyncConfig(db, offDuty)
    await expect(saveSale(db, sale('s2'))).rejects.toThrow('会計担当')
    await expect(cancelSale(db, 's1', 't')).rejects.toThrow('会計担当')
    expect((await loadAll(db)).sales).toEqual([sale('s1')])
  })
  it('会計の記録がある端末を、閲覧や別の共有シートにつながない', async () => {
    await setSyncConfig(db, { ...config, book: 'A' })
    await saveSale(db, sale('s1'))
    await setSyncConfig(db, undefined)
    await expect(setSyncConfig(db, { ...config, book: 'B' })).rejects.toThrow('別の共有シート')
    await expect(setSyncConfig(db, { ...offDuty, role: 'viewer', book: 'A' })).rejects.toThrow('会計の記録')
    expect((await loadAll(db)).syncConfig).toBeUndefined()
    await setSyncConfig(db, { ...offDuty, book: 'A' })
    await clearAll(db)
    await setSyncConfig(db, { ...config, book: 'B' })
  })
  it('ほかの端末での取消を取り込み、送信済みにする', async () => {
    await saveSale(db, sale('s1'))
    await setSyncConfig(db, offDuty)
    await applyCanceled(db, config, { s1: 't', 知らない会計: 't' })
    expect(await loadAll(db)).toMatchObject({ sales: [{ id: 's1', canceledAt: 't' }], synced: { s1: 't' } })
    expect((await loadAll(db)).sales).toHaveLength(1)
  })
  it('前の担当への遅れた応答で、始め直した担当を止めない', async () => {
    await setSyncConfig(db, { ...config, duty: '2' })
    await expect(patchSyncConfig(db, { ...config, duty: '1' }, { onDuty: false })).rejects.toThrow('変わりました')
    expect((await loadAll(db)).syncConfig?.onDuty).toBe(true)
  })
  it('バックアップを通しても、別の共有シートへ会計を混ぜない', async () => {
    await setSyncConfig(db, { ...config, book: 'A' })
    await saveSale(db, sale('s1'))
    const backup = parseBackup(JSON.stringify(await exportBackup(db, 't')))
    const other = await openDb(`test-${n++}`)
    await restoreBackup(other, backup)
    await expect(setSyncConfig(other, { ...config, book: 'B' })).rejects.toThrow('別の共有シート')
    await clearAll(other)
    await setSyncConfig(other, { ...offDuty, book: 'B' })
    await expect(restoreBackup(other, backup)).rejects.toThrow('別の共有シート')
    expect((await loadAll(other)).sales).toEqual([])
  })
  it('単独で会計した端末や、商品を登録した端末の記録を、接続で失わせない', async () => {
    await expect(setSyncConfig(db, { ...offDuty, role: 'viewer', book: 'A' })).rejects.toThrow('商品')
    await saveSale(db, sale('s1'))
    await expect(setSyncConfig(db, { ...offDuty, book: 'A' })).rejects.toThrow('別の共有シート')
    expect(await loadAll(db)).toMatchObject({ syncConfig: undefined, products: [{ id: 'a' }], sales: [{ id: 's1' }] })
    await clearAll(db)
    await setSyncConfig(db, { ...offDuty, role: 'viewer', book: 'A' })
  })
  it('会計担当のままでは、全データを置き換えない', async () => {
    await setSyncConfig(db, config)
    await expect(clearAll(db)).rejects.toThrow('会計を終えて')
    await setSyncConfig(db, offDuty)
    await db.put('meta', { holder: { name: '店主', device: 'd', since: '' }, lastSyncAt: null }, 'shared')
    await expect(clearAll(db)).rejects.toThrow('会計を終えて')
    expect((await loadAll(db)).products).toHaveLength(1)
  })
  it('遅れて終わった古い接続の処理を、新しい接続に反映しない', async () => {
    await setSyncConfig(db, { ...offDuty, url: '別' })
    const empty = { products: [], events: [], eventItems: [] }
    for (const work of [patchSyncConfig(db, config, { onDuty: true }), mergeSales(db, config, [sale('x')]), replaceSales(db, config, []), replaceCatalog(db, config, empty)]) {
      await expect(work).rejects.toThrow('接続先が変わりました')
    }
    expect(await loadAll(db)).toMatchObject({ syncConfig: { onDuty: false }, sales: [], products: [{ id: 'a' }] })
  })
  it('会計の入力中は、頒布物を置き換えない', async () => {
    await setSyncConfig(db, config)
    await db.put('meta', { saleId: 's2', eventId: 'e', qty: { a: 1 } }, 'cart')
    await expect(replaceCatalog(db, config, { products: [], events: [], eventItems: [] })).rejects.toThrow('入力中')
    expect((await loadAll(db)).products).toHaveLength(1)
  })
  it('引き継ぎで、端末だけの会計と未送信の取消を失わない', async () => {
    for (const id of ['local', 'canceled', 'both']) await saveSale(db, sale(id))
    await cancelSale(db, 'canceled', 't')
    await setSyncConfig(db, offDuty)
    await mergeSales(db, offDuty, [sale('canceled'), { ...sale('both'), canceledAt: 'シート' }, sale('remote')])
    const { sales, synced } = await loadAll(db)
    expect(Object.fromEntries(sales.map((s) => [s.id, s.canceledAt]))).toEqual({ local: undefined, canceled: 't', both: 'シート', remote: undefined })
    expect(synced).toEqual({ canceled: 'active', both: 'シート', remote: 'active' })
  })
  it('頒布物を置き換えても、会計と接続は残る', async () => {
    await setSyncConfig(db, offDuty)
    await patchSyncConfig(db, offDuty, { onDuty: true })
    await saveSale(db, sale('s1'))
    await replaceCatalog(db, config, { products: [], events: [{ id: 'n', name: '新', date: '2027-01-01', showStock: true, hidden: false }], eventItems: [] })
    expect(await loadAll(db)).toMatchObject({ sales: [{ id: 's1' }], syncConfig: config, currentEventId: 'n', products: [], eventItems: [] })
  })
  it('接続時に架空データだけを取り除く', async () => {
    const sample = sampleData()
    for (const p of sample.products) await db.put('products', p)
    for (const i of sample.eventItems) await db.put('eventItems', i)
    await db.put('events', sample.events[0]!)
    await db.put('sales', { ...sale('demo'), eventId: 'sample-event' })
    await saveSale(db, sale('real'))
    await removeSample(db)
    const after = await loadAll(db)
    expect([after.products, after.events, after.eventItems, after.sales].map((x) => x.length)).toEqual([1, 1, 1, 1])
    expect(after.sales[0]?.id).toBe('real')
  })
})

describe('バックアップ', () => {
  it('書き出して復元すると画像と売上を含めて一致する', async () => {
    await saveSale(db, sale('s1'))
    await saveSale(db, sale('s2'))
    await cancelSale(db, 's2', '2026-12-29T04:00:00.000Z')
    const before = await loadAll(db)
    const text = JSON.stringify(await exportBackup(db, 't'))
    const other = await openDb(`test-${n++}`)
    await other.put('sales', sale('消える会計'))
    await restoreBackup(other, parseBackup(text))
    const after = await loadAll(other)
    for (const key of ['products', 'events', 'eventItems', 'sales'] as const) expect(after[key]).toEqual(before[key])
  })
  it('IDの重複や、金額の合わない会計を拒否する', async () => {
    await saveSale(db, sale('s1'))
    const good = await exportBackup(db, 't')
    const withSale = (over: object) => () => parseBackup(JSON.stringify({ ...good, sales: [{ ...sale('s1'), ...over }] }))
    expect(withSale({})).not.toThrow()
    for (const over of [{ total: 1500 }, { received: 100 }, { change: 0 }, { lines: [] }, { canceledAt: 'x' }]) expect(withSale(over)).toThrow('壊れて')
    for (const key of ['products', 'events', 'eventItems', 'sales'] as const) {
      expect(() => parseBackup(JSON.stringify({ ...good, [key]: [...good[key], ...good[key]] }))).toThrow('重複')
    }
  })
  it('存在しない商品を指すデータを拒否し、消した商品の過去の会計は残せる', async () => {
    await saveSale(db, sale('s1'))
    const good = await exportBackup(db, 't')
    const set = { ...good.products[0]!, id: 's', kind: 'sharedSet' as const, components: [{ productId: 'なし', qty: 1 }] }
    expect(() => parseBackup(JSON.stringify({ ...good, products: [] }))).toThrow('不足')
    expect(() => parseBackup(JSON.stringify({ ...good, events: [] }))).toThrow('不足')
    expect(() => parseBackup(JSON.stringify({ ...good, products: [...good.products, set] }))).toThrow('不足')
    // 一覧から外れて集計用に残っている商品は、構成品がなくてもよい
    expect(() => parseBackup(JSON.stringify({ ...good, products: [...good.products, { ...set, hidden: true }] }))).not.toThrow()
    expect(() => parseBackup(JSON.stringify({ ...good, products: [], eventItems: [] }))).not.toThrow()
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
