import { useState, type FormEvent } from 'react'
import type { AppData } from '../db/db'
import type { Product, ProductKind } from '../domain/types'
import { shrinkImage } from '../image'
import { newId, type Store } from '../store'
import { Cover, KIND_LABEL, Modal, parseCount, useAsk } from './common'

export function Products({ store, data }: { store: Store; data: AppData }) {
  const [editing, setEditing] = useState<Product | null>(null)
  const create = () => setEditing({ id: newId(), name: '', kind: 'single', components: [], hidden: false, createdAt: new Date().toISOString() })
  return (
    <div className="page">
      <div className="page-head"><h1>商品</h1>{!data.syncConfig && <button type="button" className="primary" onClick={create}>商品を追加</button>}</div>
      {data.syncConfig && <p className="hint">接続中は、共有シートの「頒布物」で編集して「同期する」を押します。</p>}
      {data.products.length === 0 && !data.syncConfig && <p className="hint">商品を追加すると、どのイベントでも使い回せます。</p>}
      <ul className="cards">
        {data.products.map((p) => (
          <li key={p.id} className={p.hidden ? 'canceled' : ''}>
            <span className="thumb"><Cover product={p} /></span>
            <div className="card-main"><strong>{p.name}</strong><p className="sub">{KIND_LABEL[p.kind]}{p.hidden && '、非表示'}</p></div>
            {!data.syncConfig && <button type="button" onClick={() => setEditing(p)}>編集</button>}
          </li>
        ))}
      </ul>
      {editing && <ProductForm key={editing.id} store={store} data={data} initial={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}

function ProductForm({ store, data, initial, onClose }: { store: Store; data: AppData; initial: Product; onClose: () => void }) {
  const ask = useAsk()
  const [draft, setDraft] = useState(initial)
  const [quantities, setQuantities] = useState<Record<string, string>>(
    () => Object.fromEntries(initial.components.map((c) => [c.productId, String(c.qty)])),
  )
  const [message, setMessage] = useState('')

  const exists = data.products.some((p) => p.id === initial.id)
  const sold = data.sales.some((s) => s.lines.some((l) => l.productId === initial.id || l.components.some((c) => c.productId === initial.id)))
  const isComponent = data.products.some((p) => p.components.some((c) => c.productId === initial.id))
  const inEvent = data.eventItems.some((i) => i.productId === initial.id)
  const singles = data.products.filter((p) => p.kind === 'single' && p.id !== initial.id && (!p.hidden || quantities[p.id]))

  const pickImage = async (file: File | undefined) => {
    if (!file) return
    try {
      const image = await shrinkImage(file)
      setDraft((d) => ({ ...d, image }))
      setMessage('')
    } catch {
      setMessage('この画像は読み込めません。JPEGかPNGを選んでください。')
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const name = draft.name.trim()
    if (!name) return setMessage('商品名を入力してください。')
    const components: Product['components'] = []
    if (draft.kind !== 'single') {
      for (const p of singles) {
        const text = quantities[p.id]?.trim()
        if (!text) continue
        const qty = parseCount(text)
        if (qty === null) return setMessage(`「${p.name}」の数は0以上の整数で入力してください。`)
        if (qty > 0) components.push({ productId: p.id, qty })
      }
      if (components.length === 0) return setMessage('セットに入れる商品の数を入力してください。')
    }
    if (draft.kind === 'sharedSet') {
      for (const event of data.events.filter((x) => !x.hidden)) {
        const has = (id: string) => data.eventItems.some((i) => i.eventId === event.id && i.productId === id)
        const missing = has(initial.id) && components.find((c) => !has(c.productId))
        if (missing) return setMessage(`先にイベント「${event.name}」へ「${data.products.find((p) => p.id === missing.productId)?.name}」の搬入数を登録してください。`)
      }
    }
    if (await store.saveProduct({ ...draft, name, components })) onClose()
  }

  const remove = async () => {
    if (await ask({ title: '商品の削除', body: `「${initial.name}」を削除します。元に戻せません。`, ok: '商品を削除' }) && await store.deleteProduct(initial.id)) onClose()
  }

  return (
    <Modal title={exists ? '商品の編集' : '商品の追加'} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">商品名<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        <div className="image-field">
          <span className="thumb"><Cover product={draft} /></span>
          <label className="field">表紙画像<input type="file" accept="image/*" onChange={(e) => pickImage(e.target.files?.[0])} /></label>
        </div>
        <label className="field">種類
          <select value={draft.kind} disabled={sold || isComponent} onChange={(e) => setDraft({ ...draft, kind: e.target.value as ProductKind })}>
            {Object.entries(KIND_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {(sold || isComponent) && <p className="hint">会計済み、またはセットに含まれる商品の種類は変更できません。</p>}
        {draft.kind !== 'single' && (
          <fieldset>
            <legend>セット1組に入れる数</legend>
            {singles.length === 0 && <p className="hint">先に単品の商品を追加してください。</p>}
            {singles.map((p) => (
              <label key={p.id} className="inline-field">{p.name}
                <input inputMode="numeric" placeholder="0" value={quantities[p.id] ?? ''} onChange={(e) => setQuantities({ ...quantities, [p.id]: e.target.value })} />
              </label>
            ))}
          </fieldset>
        )}
        {exists && <label className="check"><input type="checkbox" checked={draft.hidden} onChange={(e) => setDraft({ ...draft, hidden: e.target.checked })} />新しいイベントの候補に出さない</label>}
        {message && <p className="message" role="alert">{message}</p>}
        <button className="primary wide">商品を保存</button>
        {exists && !sold && !isComponent && !inEvent && <button type="button" className="danger wide" onClick={remove}>商品を削除</button>}
      </form>
    </Modal>
  )
}
