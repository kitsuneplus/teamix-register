import { beforeEach, describe, expect, it } from 'vitest'
import code from '../../gas/Code.gs?raw'

/** Code.gsが使う範囲だけのシートの代役。 */
class FakeSheet {
  rows: unknown[][] = []
  failNextWrite = false
  getLastRow() { return this.rows.length }
  getRange(row: number, col: number, height = 1, width = 1) {
    return {
      getValues: () => Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => this.rows[row - 1 + r]?.[col - 1 + c] ?? '')),
      setValues: (values: unknown[][]) => {
        if (this.failNextWrite) { this.failNextWrite = false; throw new Error('書き込み失敗') }
        values.forEach((line, r) => line.forEach((v, c) => { (this.rows[row - 1 + r] ??= [])[col - 1 + c] = v }))
      },
    }
  }
}

let sales: FakeSheet
let lines: FakeSheet
let locked: boolean
let post: (body: unknown) => { ok: boolean; error?: string; results?: { id: string; canceled: boolean }[] }

beforeEach(() => {
  sales = new FakeSheet()
  lines = new FakeSheet()
  sales.rows = [['見出し']]
  lines.rows = [['見出し']]
  locked = false
  const sheets: Record<string, FakeSheet> = { 会計: sales, 明細: lines }
  const doPost = new Function(
    'SpreadsheetApp', 'LockService', 'PropertiesService', 'ContentService', 'Utilities', `${code}\nreturn doPost`,
  )(
    { getActiveSpreadsheet: () => ({ getSheetByName: (n: string) => sheets[n] ?? null }), flush() {} },
    { getScriptLock: () => ({ tryLock: () => (locked = true), hasLock: () => locked, releaseLock: () => { locked = false } }) },
    { getScriptProperties: () => ({ getProperty: () => 'secret' }) },
    { MimeType: { JSON: 'json' }, createTextOutput: (text: string) => ({ setMimeType: () => text }) },
    { formatDate: (d: Date) => d.toISOString() },
  ) as (e: unknown) => string
  post = (body) => JSON.parse(doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }))
})

const sale = (id: string, over: object = {}) => ({
  id, event: 'C109', at: '2026-12-29T03:00:00.000Z', total: 1900, received: 2000, change: 100, canceledAt: null,
  lines: [
    { name: 'A', kind: 'single', unitPrice: 500, qty: 1, components: [] },
    { name: 'セット', kind: 'sharedSet', unitPrice: 1400, qty: 1, components: [{ name: 'A', qty: 1 }, { name: 'B', qty: 1 }] },
  ],
  ...over,
})
const send = (...items: object[]) => post({ key: 'secret', sales: items })

describe('Code.gs', () => {
  it('キーが違えば何も書かない', () => {
    expect(post({ key: 'x', sales: [sale('s1')] })).toEqual({ ok: false, error: 'key' })
    expect(post({ sales: [sale('s1')] })).toEqual({ ok: false, error: 'key' })
    expect(sales.rows).toHaveLength(1)
  })
  it('壊れた送信でも応答を返し、排他を残さない', () => {
    expect(post('{').ok).toBe(false)
    expect(post({ key: 'secret', sales: 'x' }).ok).toBe(false)
    expect(locked).toBe(false)
  })
  it('接続確認ではシートに書かない', () => {
    expect(post({ key: 'secret', ping: true })).toEqual({ ok: true, results: [] })
    expect(sales.rows).toHaveLength(1)
  })
  it('会計と明細を書き、再送しても増えない', () => {
    expect(send(sale('s1'), sale('s2')).results).toEqual([{ id: 's1', canceled: false }, { id: 's2', canceled: false }])
    expect(send(sale('s1')).ok).toBe(true)
    expect(sales.rows).toHaveLength(3)
    expect(lines.rows).toHaveLength(5)
    expect(sales.rows[1]).toEqual(['s1', 'C109', expect.any(String), 1900, 2000, 100, '有効', '', 'A×1、セット×1', expect.any(String)])
    expect(lines.rows[2]).toEqual(['s1', 'C109', expect.any(String), 'セット', 'セット（在庫共有）', 1400, 1, 1400, 'A×1、B×1', '有効'])
  })
  it('取消で会計と明細の状態を変え、古い送信では戻さない', () => {
    send(sale('s1'), sale('s2'))
    expect(send(sale('s1', { canceledAt: '2026-12-29T04:00:00.000Z' })).results).toEqual([{ id: 's1', canceled: true }])
    expect(send(sale('s1')).results).toEqual([{ id: 's1', canceled: true }])
    expect(sales.rows.map((r) => r[6])).toEqual([undefined, '取消済み', '有効'])
    expect(lines.rows.map((r) => r[9])).toEqual([undefined, '取消済み', '取消済み', '有効', '有効'])
  })
  it('明細だけ書けて止まっても、再送で重複しない', () => {
    sales.failNextWrite = true
    expect(send(sale('s1')).ok).toBe(false)
    expect(lines.rows).toHaveLength(3)
    expect(send(sale('s1', { canceledAt: '2026-12-29T04:00:00.000Z' })).ok).toBe(true)
    expect(sales.rows).toHaveLength(2)
    expect(lines.rows).toHaveLength(3)
    expect(lines.rows[1]?.[9]).toBe('取消済み')
  })
  it('数式に見える商品名を文字として書く', () => {
    send(sale('s1', { event: '=X()', lines: [{ name: '+1', kind: 'single', unitPrice: 0, qty: 1, components: [] }] }))
    expect(sales.rows[1]?.[1]).toBe("'=X()")
    expect(lines.rows[1]?.[3]).toBe("'+1")
  })
})
