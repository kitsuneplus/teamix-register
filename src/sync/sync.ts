import { isSale } from '../db/backup'
import type { EventInfo, Sale } from '../domain/types'
import type { RawCatalog } from './catalog'

export type Role = 'register' | 'viewer'

export interface SyncConfig {
  url: string
  key: string
  /** 発行された人の名前と役割。 */
  name: string
  role: Role
  /** この端末を見分けるID。 */
  device: string
  /** この端末が会計担当か。圏外でも会計を続けられるよう端末に控える。 */
  onDuty: boolean
  /** 会計を始めるたびに変わる印。 */
  duty?: string
  /** 共有シートを見分けるID。 */
  book?: string
}

export interface SharedInfo {
  holder: { name: string; device: string; since: string; duty?: string } | null
  lastSyncAt: string | null
  book?: string
}

/** シート側でこの端末が会計担当になっているか。終えた確認が取れていない間は、端末で止めた後もtrue。 */
export const holdsDuty = (config?: SyncConfig, shared?: SharedInfo): boolean =>
  !!config && (config.onDuty || shared?.holder?.device === config.device)

/** 会計ID → シートで確認できた状態（'active' または取消日時）。 */
export type Synced = Record<string, string>

export const BATCH_SIZE = 50
const TIMEOUT_MS = 45_000

export const stateOf = (sale: Sale): string => sale.canceledAt ?? 'active'

export const pendingSales = (sales: Sale[], synced: Synced): Sale[] => sales.filter((s) => synced[s.id] !== stateOf(s))

/** 秘密キーを別の場所へ送らないよう、GASの公開URLだけを認める。 */
export const isGasUrl = (url: string): boolean =>
  /^https:\/\/script\.google\.com\/(a\/macros\/[\w.-]+|macros)\/s\/[\w-]+\/exec$/.test(url)

/** 接続コード（ウェブアプリのURL + # + 秘密キー）を読む。 */
export function parseConnectCode(text: string): { url: string; key: string } | null {
  const [url, key, ...rest] = text.replace(/\s/g, '').split('#')
  return url && isGasUrl(url) && key && /^[\w-]{32,}$/.test(key) && rest.length === 0 ? { url, key } : null
}

const ERRORS: Record<string, string> = {
  key: '秘密キーが違うか、停止されています',
  role: 'このキーの役割ではできない操作です',
  busy: 'シートが混み合っています。少し待ってやり直してください',
  format: 'Apps Scriptが古い可能性があります',
  server: 'シートの処理に失敗しました',
}

type Target = Pick<SyncConfig, 'url' | 'key'>
interface Envelope { member: { name: string; role: Role }; info: SharedInfo }

async function call<T>(target: Target, action: string, body: object, fetcher: typeof fetch): Promise<T & Envelope> {
  let text: string
  try {
    const response = await fetcher(target.url, {
      method: 'POST',
      // GASは事前確認（プリフライト）に応答できないため、text/plainで送る
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: target.key, action, ...body }),
      credentials: 'omit',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Googleからエラーが返りました（${response.status}）`)
    text = await response.text()
  } catch (e) {
    throw e instanceof Error && e.message.startsWith('Google') ? e : new Error('通信できません')
  }
  let reply: { ok?: unknown; error?: string; detail?: string; data?: T & Envelope }
  try {
    reply = JSON.parse(text)
  } catch {
    throw new Error('正しい応答がありません。ウェブアプリの公開設定（アクセスできるユーザー：全員）を確認してください')
  }
  if (reply.ok !== true || !reply.data?.member || !reply.data.info) {
    throw new Error((ERRORS[reply.error ?? ''] ?? '正しい応答がありません') + (reply.detail ? `（${reply.detail}）` : ''))
  }
  return reply.data
}

function checkedSales(sales: unknown): Sale[] {
  if (!Array.isArray(sales) || !sales.every(isSale)) throw new Error('シートの会計データを読み取れません')
  return sales as Sale[]
}

export const hello = async (target: Target, fetcher: typeof fetch = fetch) => call<object>(target, 'hello', {}, fetcher)

/** 会計を送る。confirmedは、シートで状態の一致を確認できたもの。canceledは、シートでだけ取消済みのものと取消日時。 */
export async function sendSales(
  config: Target, sales: Sale[], events: EventInfo[], fetcher: typeof fetch = fetch,
): Promise<{ confirmed: Synced; canceled: Record<string, string>; conflicts: number; info: SharedInfo }> {
  const { results, info } = await call<{ results: { id: string; canceled: boolean; canceledAt?: string; conflict?: boolean }[] }>(config, 'sync', {
    sales: sales.map((sale) => ({ event: events.find((e) => e.id === sale.eventId)?.name ?? '（不明）', sale })),
  }, fetcher)
  if (!Array.isArray(results)) throw new Error('正しい応答がありません')
  const confirmed: Synced = {}
  const canceled: Record<string, string> = {}
  for (const sale of sales) {
    const result = results.find((r) => r.id === sale.id)
    if (!result || result.conflict) continue
    if (result.canceled === !!sale.canceledAt) confirmed[sale.id] = stateOf(sale)
    else if (result.canceledAt) canceled[sale.id] = result.canceledAt
  }
  return { confirmed, canceled, conflicts: results.filter((r) => r.conflict).length, info }
}

export async function fetchSales(config: Target, fetcher: typeof fetch = fetch): Promise<{ sales: Sale[]; info: SharedInfo }> {
  const { sales, info } = await call<{ sales: unknown }>(config, 'pull', {}, fetcher)
  return { sales: checkedSales(sales), info }
}

/** ほかの端末が担当中なら sales は null。 */
export async function startDuty(config: SyncConfig, force: boolean, duty: string, fetcher: typeof fetch = fetch): Promise<{ sales: Sale[] | null; info: SharedInfo }> {
  const { held, sales, info } = await call<{ held: boolean; sales?: unknown }>(config, 'start', { device: config.device, force, duty }, fetcher)
  return { sales: held ? null : checkedSales(sales), info }
}

export const endDuty = async (config: SyncConfig, duty: string | undefined, fetcher: typeof fetch = fetch) =>
  (await call(config, 'end', { device: config.device, duty }, fetcher)).info

export const fetchCatalog = (config: Target, fetcher: typeof fetch = fetch): Promise<RawCatalog> =>
  call<RawCatalog>(config, 'catalog', {}, fetcher)

export async function fetchCover(config: Target, id: string, fetcher: typeof fetch = fetch): Promise<Blob> {
  const { type, base64 } = await call<{ type: string; base64: string }>(config, 'cover', { id }, fetcher)
  return new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type })
}
