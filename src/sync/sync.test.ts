import { describe, expect, it, vi } from 'vitest'
import type { Sale } from '../domain/types'
import { checkConnection, isGasUrl, pendingSales, sendSales, type SyncConfig } from './sync'

const config: SyncConfig = { url: 'https://script.google.com/macros/s/AKfy_c-1/exec', key: 'k' }
const sale = (id: string, canceledAt?: string): Sale => ({
  id, eventId: 'e', at: '2026-12-29T03:00:00.000Z', total: 500, received: 500, change: 0, canceledAt,
  lines: [{ productId: 'a', name: 'A', kind: 'single', unitPrice: 500, qty: 1, components: [] }],
})
const replying = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>

describe('未送信の判定', () => {
  it('送信後の取消は、もう一度送る', () => {
    expect(pendingSales([sale('1'), sale('2')], { 1: 'active' }).map((s) => s.id)).toEqual(['2'])
    expect(pendingSales([sale('1', 't')], { 1: 'active' })).toHaveLength(1)
    expect(pendingSales([sale('1', 't')], { 1: 't' })).toHaveLength(0)
  })
})

describe('送信', () => {
  it('応答で確認できた会計だけを送信済みにする', async () => {
    const f = replying({ ok: true, results: [{ id: '1', canceled: false }] })
    expect(await sendSales(config, [sale('1'), sale('2')], [], f)).toEqual({ 1: 'active' })
  })
  it('取消状態が食い違う会計は送信済みにしない', async () => {
    const f = replying({ ok: true, results: [{ id: '1', canceled: false }, { id: '2', canceled: true }] })
    expect(await sendSales(config, [sale('1', 't'), sale('2', 't')], [], f)).toEqual({ 2: 't' })
  })
  it('キーは本文だけに入れ、事前確認の要らない形式で送る', async () => {
    const f = replying({ ok: true, results: [] })
    await sendSales(config, [sale('1')], [{ id: 'e', name: 'C109', date: '', showStock: true, hidden: false }], f)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(config.url)
    expect(new Headers(init.headers).get('content-type')).toMatch(/^text\/plain/)
    expect(JSON.parse(init.body as string)).toMatchObject({ key: 'k', sales: [{ id: '1', event: 'C109', canceledAt: null }] })
  })
  it('失敗を日本語で伝える', async () => {
    await expect(checkConnection(config, replying({ ok: false, error: 'key' }))).rejects.toThrow('秘密キー')
    await expect(checkConnection(config, replying('<html>'))).rejects.toThrow('公開設定')
    await expect(checkConnection(config, replying('x', 500))).rejects.toThrow('500')
    await expect(checkConnection(config, vi.fn(async () => { throw new TypeError('x') }))).rejects.toThrow('通信')
  })
})

it('GASの公開URLだけを受け付ける', () => {
  expect(isGasUrl(config.url)).toBe(true)
  for (const url of ['http://script.google.com/macros/s/a/exec', 'https://script.google.com/macros/s/a/dev', 'https://script.google.com.evil.test/macros/s/a/exec', 'https://evil.test/?https://script.google.com/macros/s/a/exec'])
    expect(isGasUrl(url)).toBe(false)
})
