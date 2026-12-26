import { describe, expect, it, vi } from 'vitest'
import type { Sale } from '../domain/types'
import { fetchSales, hello, isGasUrl, parseConnectCode, pendingSales, sendSales, type SyncConfig } from './sync'

const config: SyncConfig = { url: 'https://script.google.com/macros/s/AKfy_c-1/exec', key: 'k', name: '店主', role: 'register', device: 'd' }
const sale = (id: string, canceledAt?: string): Sale => ({
  id, eventId: 'e', at: '2026-12-29T03:00:00.000Z', total: 500, received: 500, change: 0, canceledAt,
  lines: [{ productId: 'a', name: 'A', kind: 'single', unitPrice: 500, qty: 1, components: [] }],
})
const replying = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch & ReturnType<typeof vi.fn>
const good = (data: object) => replying({ ok: true, data: { member: { name: '店主', role: 'register' }, info: { holder: null, lastSyncAt: null }, ...data } })

it('送信後に取り消した会計は、もう一度送る', () => {
  expect(pendingSales([sale('1'), sale('2')], { 1: 'active' }).map((s) => s.id)).toEqual(['2'])
  expect(pendingSales([sale('1', 't')], { 1: 'active' })).toHaveLength(1)
  expect(pendingSales([sale('1', 't')], { 1: 't' })).toHaveLength(0)
})

describe('送信', () => {
  it('応答で状態の一致を確認できた会計だけを送信済みにする', async () => {
    const f = good({ results: [{ id: '1', canceled: false }, { id: '2', canceled: false }, { id: '3', canceled: true, canceledAt: 't' }] })
    expect((await sendSales(config, [sale('1'), sale('2', 't'), sale('3', 't'), sale('4')], [], f)).confirmed).toEqual({ 1: 'active', 3: 't' })
  })
  it('シートで取消済みの会計は、取消日時を受け取る', async () => {
    const f = good({ results: [{ id: '1', canceled: true, canceledAt: 't' }] })
    expect(await sendSales(config, [sale('1')], [], f)).toMatchObject({ confirmed: {}, canceled: { 1: 't' } })
  })
  it('両方の端末で取り消した会計は、シートの取消日時に合わせる', async () => {
    const f = good({ results: [{ id: '1', canceled: true, canceledAt: '先' }] })
    expect(await sendSales(config, [sale('1', '後')], [], f)).toMatchObject({ confirmed: {}, canceled: { 1: '先' } })
  })
  it('内容が食い違う会計は、送信済みにしない', async () => {
    const f = good({ results: [{ id: '1', canceled: false, conflict: true }] })
    expect((await sendSales(config, [sale('1')], [], f)).confirmed).toEqual({})
  })
  it('キーは本文だけに入れ、事前確認の要らない形式で送る', async () => {
    const f = good({ results: [] })
    await sendSales(config, [sale('1')], [{ id: 'e', name: 'C109', date: '', showStock: true, hidden: false }], f)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(config.url)
    expect(new Headers(init.headers).get('content-type')).toMatch(/^text\/plain/)
    expect(JSON.parse(init.body as string)).toMatchObject({ key: 'k', action: 'sync', sales: [{ event: 'C109', sale: { id: '1' } }] })
  })
  it('失敗を日本語で伝える', async () => {
    await expect(hello(config, replying({ ok: false, error: 'key' }))).rejects.toThrow('秘密キー')
    await expect(hello(config, replying('<html>'))).rejects.toThrow('公開設定')
    await expect(hello(config, replying({ ok: true }))).rejects.toThrow('正しい応答')
    await expect(hello(config, replying('x', 500))).rejects.toThrow('500')
    await expect(hello(config, vi.fn(async () => { throw new TypeError('x') }))).rejects.toThrow('通信')
  })
})

it('壊れた会計データを受け取らない', async () => {
  await expect(fetchSales(config, good({ sales: [{ id: 'x' }] }))).rejects.toThrow('読み取れません')
  expect((await fetchSales(config, good({ sales: [sale('1')] }))).sales).toHaveLength(1)
})

it('接続コードを読む', () => {
  const key = 'a'.repeat(64)
  expect(parseConnectCode(` ${config.url}#${key}\n`)).toEqual({ url: config.url, key })
  for (const text of ['', config.url, `${config.url}#短い`, `https://evil.test/exec#${key}`, `${config.url}#${key}#x`]) expect(parseConnectCode(text)).toBeNull()
})

it('GASの公開URLだけを受け付ける', () => {
  expect(isGasUrl(config.url)).toBe(true)
  for (const url of ['http://script.google.com/macros/s/a/exec', 'https://script.google.com/macros/s/a/dev', 'https://script.google.com.evil.test/macros/s/a/exec', 'https://evil.test/?https://script.google.com/macros/s/a/exec'])
    expect(isGasUrl(url)).toBe(false)
})
