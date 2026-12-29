import { ErrorState } from './ui'

/**
 * Shown in place of a route page whose code could not be fetched. Retry reloads
 * TrustLens, which fetches the current build's chunks again.
 */
export function PageLoadFailed() {
  return (
    <ErrorState
      title="This page did not load"
      message="The browser could not fetch this page's code. Retry reloads TrustLens."
      onRetry={() => window.location.reload()}
    />
  )
}
