import { useState } from 'react'
import { useAsync } from './useAsync'

const WINDOW_SIZE = 50

export function useHistoryWindow<T>(load: (limit: number) => Promise<{ items: T[] }>) {
  const [limit, setLimit] = useState(WINDOW_SIZE)
  // Grow the API's newest-first prefix and keep the last successful rows during requests.
  const history = useAsync(async () => {
    const { items } = await load(limit + 1)
    return { items: items.slice(0, limit), hasMore: items.length > limit, limit }
  }, limit, true)

  const extending = limit > (history.data?.limit ?? WINDOW_SIZE)
  function loadOlder() {
    if (history.loading) return
    if (extending) {
      if (history.error) history.reload()
      return
    }
    setLimit((current) => current + WINDOW_SIZE)
  }

  return { ...history, loadOlder }
}
