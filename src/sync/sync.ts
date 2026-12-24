import type { EventInfo, Sale } from '../domain/types'

export interface SyncConfig {
  url: string
  key: string
}

/** 会計ID → シートで確認できた状態（'active' または取消日時）。 */
export type Synced = Record<string, string>

export const BATCH_SIZE = 50
const TIMEOUT_MS = 30_000

const stateOf = (sale: Sale) => sale.canceledAt ?? 'active'

export const pendingSales = (sales: Sale[], synced: Synced): Sale[] => sales.filter((s) => synced[s.id] !== stateOf(s))

/** 秘密キーを別の場所へ送らないよう、GASの公開URLだけを認める。 */
export const isGasUrl = (url: string): boolean =>
  /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(url)

const ERRORS: Record<string, string> = {
  key: '秘密キーが違います',
  busy: 'シートが混み合っています',
  format: 'シート側のスクリプトが古い可能性があります',
  server: 'シートへの書き込みに失敗しました',
}

async function post(config: SyncConfig, body: object, fetcher: typeof fetch): Promise<{ id: string; canceled: boolean }[]> {
  let response: Response
  try {
    response = await fetcher(config.url, {
      method: 'POST',
      // GASは事前確認（プリフライト）に応答できないため、text/plainで送る
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: config.key, ...body }),
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new Error('通信できません')
  }
  if (!response.ok) throw new Error(`Googleからエラーが返りました（${response.status}）`)
  let data: { ok?: unknown; error?: string; detail?: string; results?: unknown }
  try {
    data = JSON.parse(await response.text())
  } catch {
    throw new Error('正しい応答がありません。ウェブアプリの公開設定（アクセスできるユーザー：全員）を確認してください')
  }
  if (data.ok !== true || !Array.isArray(data.results)) {
    throw new Error((ERRORS[data.error ?? ''] ?? '正しい応答がありません') + (data.detail ? `（${data.detail}）` : ''))
  }
  return data.results
}

export const checkConnection = async (config: SyncConfig, fetcher: typeof fetch = fetch): Promise<void> => {
  await post(config, { ping: true }, fetcher)
}

/** 会計を送り、シートで状態の一致を確認できたものだけを返す。 */
export async function sendSales(config: SyncConfig, sales: Sale[], events: EventInfo[], fetcher: typeof fetch = fetch): Promise<Synced> {
  const results = await post(config, {
    sales: sales.map((s) => ({
      id: s.id, event: events.find((e) => e.id === s.eventId)?.name ?? '（不明）', at: s.at,
      total: s.total, received: s.received, change: s.change, canceledAt: s.canceledAt ?? null,
      lines: s.lines.map((l) => ({
        name: l.name, kind: l.kind, unitPrice: l.unitPrice, qty: l.qty,
        components: l.components.map((c) => ({ name: c.name, qty: c.qty })),
      })),
    })),
  }, fetcher)
  const confirmed: Synced = {}
  for (const sale of sales) {
    const result = results.find((r) => r.id === sale.id)
    if (result && result.canceled === !!sale.canceledAt) confirmed[sale.id] = stateOf(sale)
  }
  return confirmed
}
