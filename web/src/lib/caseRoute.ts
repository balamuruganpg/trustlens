import { useCallback } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'

export function useCaseRoute() {
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const { pathname, search } = location
  const key = (location.state as { caseViewKey?: string } | null)?.caseViewKey ?? location.key

  const showSavedCase = useCallback((id: string) => {
    // Keep the current editor mounted when replacing its URL with the saved case link.
    if (window.location.pathname !== pathname || window.location.search !== search) return
    setParams({ id }, { replace: true, state: { caseViewKey: key } })
  }, [key, pathname, search, setParams])

  return { key, params, setParams, showSavedCase }
}
