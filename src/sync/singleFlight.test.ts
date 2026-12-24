import { expect, it } from 'vitest'
import { singleFlight } from './singleFlight'

it('待たずに終わった処理の後も、次の処理を実行する', async () => {
  let count = 0
  const run = singleFlight(async () => ++count)
  expect(await run()).toBe(1)
  expect(await run()).toBe(2)
})

it('実行中の呼び出しは同じ処理を共有し、失敗の後もやり直せる', async () => {
  let count = 0
  const run = singleFlight(async () => {
    count++
    await Promise.resolve()
    if (count === 1) throw new Error('失敗')
    return count
  })
  const results = await Promise.allSettled([run(), run()])
  expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  expect(count).toBe(1)
  expect(await run()).toBe(2)
})
