/** 実行中に呼ばれたら新しく始めず、同じ結果を待つ。 */
export function singleFlight<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null
  return () => {
    // workが待たずに終わることもあるので、必ず代入した後で印を消す
    running ??= Promise.resolve().then(work).finally(() => { running = null })
    return running
  }
}
