/**
 * The module shape `React.lazy` expects from a page loader.
 */
export type PageModule<Page> = { default: Page }

/**
 * Loads a route page's code and settles a failure to `fallback`.
 *
 * React caches a lazy component's first result for the whole session, so a
 * rejected chunk fetch (offline, or a redeploy replaced the hashed file) would
 * otherwise rethrow on every visit to that page. A loader that throws before it
 * returns a promise counts as a failed fetch too.
 */
export function settlePageChunk<Page>(load: () => Promise<Page>, fallback: Page): Promise<PageModule<Page>> {
  return Promise.resolve()
    .then(load)
    .then(
      (page) => ({ default: page }),
      () => ({ default: fallback }),
    )
}
