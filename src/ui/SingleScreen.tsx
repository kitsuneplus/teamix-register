import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

const WAIT_MS = 2_000

/**
 * 同じ端末では、最後に開いた1つの画面だけを動かす。
 * 2つの画面が同じ入力中の会計を持つと、別々のお客さんの会計が1件になるため。
 */
export function SingleScreen({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'waiting' | 'active' | 'taken'>('waiting')
  const turn = useRef(0)
  const take = useCallback(() => {
    const mine = ++turn.current
    const update = (next: 'active' | 'taken') => { if (mine === turn.current) setState(next) }
    if (!navigator.locks) return update('active')
    // この仕組みが動かない端末でも、レジは必ず開く
    const timer = setTimeout(() => update('active'), WAIT_MS)
    let held = false
    navigator.locks.request('teamix-screen', { steal: true }, () => {
      held = true
      clearTimeout(timer)
      update('active')
      // 画面を閉じるか、ほかの画面に移るまで持ち続ける
      return new Promise<void>(() => {})
    }).catch(() => {
      clearTimeout(timer)
      update(held ? 'taken' : 'active')
    })
  }, [])
  useEffect(take, [take])
  if (state === 'active') return children
  if (state === 'waiting') return null
  return (
    <div className="empty">
      <p>TeaMIX Registerは、この端末の別の画面で使用中です。</p>
      <button type="button" className="primary" onClick={take}>この画面で使う</button>
    </div>
  )
}
