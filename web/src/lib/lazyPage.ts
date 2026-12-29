import { lazy, type ComponentType } from 'react'
import { PageLoadFailed } from '../components/PageLoadFailed'
import { settlePageChunk } from './pageChunk.ts'

/**
 * A route page whose code loads on first visit. A failed chunk fetch renders
 * `PageLoadFailed`, whose Retry reloads TrustLens to fetch the current chunks.
 */
export function lazyPage(load: () => Promise<ComponentType>) {
  return lazy(() => settlePageChunk(load, PageLoadFailed))
}
