import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Product, ProductKind } from '../domain/types'

export const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`

export const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export const KIND_LABEL: Record<ProductKind, string> = {
  single: '単品',
  sharedSet: 'セット（単品と在庫共有）',
  independentSet: 'セット（袋詰め済み）',
}

/** 全角数字も受け付ける。0以上の整数でなければnull。 */
export function parseCount(text: string): number | null {
  const normalized = text.normalize('NFKC').replaceAll(',', '').trim()
  return /^\d{1,7}$/.test(normalized) ? Number(normalized) : null
}

export function Cover({ product }: { product: Pick<Product, 'name' | 'image'> }) {
  return product.image
    ? <img className="cover" src={product.image} alt="" draggable={false} />
    : <span className="cover cover-empty">{product.name}</span>
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog ref={ref} className="modal" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }}>
      <header className="modal-head">
        <h2>{title}</h2>
        <button type="button" className="quiet" onClick={onClose}>閉じる</button>
      </header>
      {children}
    </dialog>
  )
}

interface Question { title: string; body: string; ok: string }
const AskContext = createContext<(q: Question) => Promise<boolean>>(async () => false)
export const useAsk = () => useContext(AskContext)

export function AskProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<(Question & { resolve: (ok: boolean) => void }) | null>(null)
  const answer = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }
  return (
    <AskContext.Provider value={(q) => new Promise((resolve) => setPending({ ...q, resolve }))}>
      {children}
      {pending && (
        <Modal title={pending.title} onClose={() => answer(false)}>
          <p>{pending.body}</p>
          <button type="button" className="danger wide" onClick={() => answer(true)}>{pending.ok}</button>
        </Modal>
      )}
    </AskContext.Provider>
  )
}
