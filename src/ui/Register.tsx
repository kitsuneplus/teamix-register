import { useEffect, useRef, useState } from 'react'
import { availableToAdd, buildSale, cartTotal, changeFor, pruneCart } from '../domain/calc'
import type { CartQty, EventInfo, Sale, SaleContext } from '../domain/types'
import type { AppData } from '../db/db'
import type { Store } from '../store'
import { Cover, formatTime, Modal, yen } from './common'

const BILLS = [500, 1000, 5000, 10000]
const MAX_CASH = 9_999_999
const RECENT_MS = 600_000

export function Register({ store, data, event }: { store: Store; data: AppData; event: EventInfo }) {
  const [cashOpen, setCashOpen] = useState(false)
  const [done, setDone] = useState<Sale | null>(null)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [adjusted, setAdjusted] = useState(false)

  const ctx: SaleContext = { eventId: event.id, products: data.products, items: data.eventItems, sales: data.sales }
  const saved = data.cart?.eventId === event.id ? data.cart : undefined
  const cart = pruneCart(ctx, saved?.qty ?? {})
  const lines = Object.entries(cart)
  const total = cartTotal(ctx, cart)

  // 在庫や販売設定の変更で減らした数量は、保存中のカートにも反映して知らせる（後で勝手に戻らないように）
  const stale = !!saved && JSON.stringify(cart) !== JSON.stringify(saved.qty)
  useEffect(() => {
    if (!stale || saving.current) return
    store.setCart(event.id, cart)
    setAdjusted(true)
    // 受け渡しの途中で合計と釣り銭が変わらないよう、確かめ直してもらう
    setCashOpen(false)
  }, [stale])
  // 同じお客さんを2人で打たないよう、ほかの人の直近の会計を知らせる
  const other = data.syncConfig && data.sales.find((s) => s.eventId === event.id && !s.canceledAt && s.by && s.by !== data.syncConfig!.name && Date.now() - Date.parse(s.at) < RECENT_MS)
  const tiles = data.products.flatMap((product) => {
    const item = data.eventItems.find((i) => i.eventId === event.id && i.productId === product.id)
    return item?.sellable ? [{ product, item }] : []
  })

  const change = (productId: string, diff: number) => {
    if (saving.current || (diff > 0 && availableToAdd(ctx, cart, productId) < diff)) return
    const next: CartQty = { ...cart, [productId]: (cart[productId] ?? 0) + diff }
    if (next[productId]! <= 0) delete next[productId]
    setDone(null)
    setAdjusted(false)
    store.setCart(event.id, next)
  }

  const complete = async (received: number) => {
    if (saving.current || !saved || lines.length === 0) return
    saving.current = true
    setBusy(true)
    try {
      const sale = buildSale(ctx, cart, received, saved.saleId, new Date().toISOString())
      if (await store.completeSale(sale)) {
        setDone(sale)
        setCashOpen(false)
      }
    } catch (e) {
      setCashOpen(false)
      store.showError(`会計は保存されていません。${e instanceof Error ? e.message : String(e)}`)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  if (tiles.length === 0) return <p className="empty">このイベントで売る商品がありません。「イベント」で商品を登録してください。</p>

  return (
    <div className="register">
      <div className="tiles">
        {tiles.map(({ product, item }) => {
          const left = availableToAdd(ctx, cart, product.id)
          const qty = cart[product.id] ?? 0
          return (
            <button
              key={product.id} type="button" className="tile" disabled={left === 0 || busy}
              aria-label={`${product.name}を1点追加、${yen(item.price)}`} onClick={() => change(product.id, 1)}
            >
              <Cover product={product} />
              {qty > 0 && <span className="badge">{qty}</span>}
              <span className="tile-name">{product.name}</span>
              <span className="tile-foot">
                <strong>{yen(item.price)}</strong>
                {left === 0 ? <span className="out">{availableToAdd(ctx, {}, product.id) > 0 ? '残りなし' : '売り切れ'}</span> : event.showStock && <span>残{left}</span>}
              </span>
            </button>
          )
        })}
      </div>

      <section className="checkout" aria-label="会計">
        {done && lines.length === 0 ? (
          <div className="done" role="status">
            <p>会計を保存しました（{yen(done.total)}）</p>
            <p className="done-change">釣り銭 <strong>{yen(done.change)}</strong></p>
          </div>
        ) : (
          <>
            {adjusted && <p className="message" role="alert">在庫や販売設定が変わったため、数量を減らしました。内容を確認してください。</p>}
            <ul className="lines">
              {lines.length === 0 && <li className="hint">表紙をタップして商品を追加</li>}
              {lines.length === 0 && other && <li className="hint">{other.by}さんも会計しています（最後は{formatTime(other.at)}に{yen(other.total)}）</li>}
              {lines.map(([id, qty]) => {
                const name = data.products.find((p) => p.id === id)?.name
                return (
                  <li key={id}>
                    <span className="line-name">{name}</span>
                    <button type="button" className="step" aria-label={`${name}を1点減らす`} onClick={() => change(id, -1)}>−</button>
                    <span className="line-qty">{qty}</span>
                    <button
                      type="button" className="step" aria-label={`${name}を1点増やす`}
                      disabled={availableToAdd(ctx, cart, id) === 0} onClick={() => change(id, 1)}
                    >＋</button>
                  </li>
                )
              })}
            </ul>
            <p className="total">合計 <strong>{yen(total)}</strong></p>
          </>
        )}
        <div className="pay">
          <button type="button" disabled={lines.length === 0 || busy} onClick={() => setCashOpen(true)}>預かり入力</button>
          <button type="button" className="primary" disabled={lines.length === 0 || busy} onClick={() => complete(total)}>丁度払い</button>
        </div>
      </section>

      {cashOpen && lines.length > 0 && (
        <CashModal total={total} busy={busy} onClose={() => setCashOpen(false)} onConfirm={complete} />
      )}
    </div>
  )
}

function CashModal({ total, busy, onClose, onConfirm }: {
  total: number; busy: boolean; onClose: () => void; onConfirm: (received: number) => void
}) {
  const [received, setReceived] = useState(0)
  const change = changeFor(total, received)
  const set = (n: number) => { if (n <= MAX_CASH) setReceived(n) }
  return (
    <Modal title="預かり入力" onClose={onClose}>
      <dl className="cash">
        <div><dt>合計</dt><dd>{yen(total)}</dd></div>
        <div><dt>預かり</dt><dd>{yen(received)}</dd></div>
        <div className={change === null ? 'short' : 'change'} aria-live="polite">
          <dt>{change === null ? '不足' : '釣り銭'}</dt><dd>{yen(change ?? total - received)}</dd>
        </div>
      </dl>
      <div className="bills">
        {BILLS.map((bill) => <button key={bill} type="button" onClick={() => set(received + bill)}>＋{bill.toLocaleString('ja-JP')}</button>)}
      </div>
      <div className="keypad">
        {[7, 8, 9, 4, 5, 6, 1, 2, 3].map((n) => <button key={n} type="button" onClick={() => set(received * 10 + n)}>{n}</button>)}
        <button type="button" onClick={() => setReceived(0)}>クリア</button>
        <button type="button" onClick={() => set(received * 10)}>0</button>
        <button type="button" onClick={() => set(received * 100)}>00</button>
      </div>
      <button type="button" className="primary wide" disabled={change === null || busy} onClick={() => onConfirm(received)}>会計を確定</button>
    </Modal>
  )
}
