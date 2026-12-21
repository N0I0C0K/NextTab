import { isCacheableFaviconUrl, readFirefoxFaviconCache, recordFirefoxFavicon } from './firefox-favicon-cache'
import { normalizePageUrl } from './page-activity/model'
import { getDefaultIconUrl, isFirefoxExtension } from './url'

const MISSING_FAVICON_PAGE = 'https://nexttab-missing-favicon.invalid/'

let defaultFaviconBytes: Promise<Uint8Array> | undefined

async function readFaviconBytes(src: string): Promise<Uint8Array> {
  const response = await fetch(src)
  if (!response.ok) throw new Error(`Favicon request failed: ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

function matchesDefaultFavicon(bytes: Uint8Array, fallback: Uint8Array): boolean {
  return bytes.length === fallback.length && bytes.every((value, index) => value === fallback[index])
}

let pendingTabs: Promise<chrome.tabs.Tab[]> | undefined

function getFirefoxTabs(): Promise<chrome.tabs.Tab[]> {
  // Share simultaneous lookups, but do not persist private URLs or stale tab icons.
  pendingTabs ??= chrome.tabs.query({}).finally(() => {
    pendingTabs = undefined
  })
  return pendingTabs
}

function getTabOrigin(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/** Chrome returns a successful image response even when a site has no favicon. */
export async function resolveFaviconUrl(
  pageUrl: string,
  failedSources: readonly string[] = [],
): Promise<string | null> {
  const src = getDefaultIconUrl(pageUrl)
  if (isFirefoxExtension()) {
    if (!src) return null
    const page = new URL(pageUrl)
    const exactHref = page.href
    const origin = page.origin
    const normalized = normalizePageUrl(pageUrl)
    const inIncognito = Boolean(chrome.extension?.inIncognitoContext)

    let usableTabs: Array<chrome.tabs.Tab & { favIconUrl: string }> = []
    try {
      const tabs = await getFirefoxTabs()
      usableTabs = tabs.filter(
        (tab): tab is chrome.tabs.Tab & { favIconUrl: string } =>
          Boolean(tab.incognito) === inIncognito &&
          isCacheableFaviconUrl(tab.favIconUrl) &&
          !failedSources.includes(tab.favIconUrl),
      )
    } catch {
      // A tab lookup failure must not prevent the cached or origin favicon from loading.
    }

    // 1. Exact URL match against currently open tabs.
    const exactTab = usableTabs.find(tab => tab.url === exactHref)
    if (exactTab) {
      if (!inIncognito && exactTab.url) void recordFirefoxFavicon(exactTab.url, exactTab.favIconUrl)
      return exactTab.favIconUrl
    }

    // 2. Normalized URL match against currently open tabs.
    if (normalized) {
      const normalizedTab = usableTabs.find(tab => normalizePageUrl(tab.url ?? '') === normalized)
      if (normalizedTab) {
        if (!inIncognito && normalizedTab.url) {
          void recordFirefoxFavicon(normalizedTab.url, normalizedTab.favIconUrl)
        }
        return normalizedTab.favIconUrl
      }
    }

    // 3. Page-level local cache (normal windows only).
    let cache: Awaited<ReturnType<typeof readFirefoxFaviconCache>> | undefined
    if (!inIncognito && normalized) {
      try {
        cache = await readFirefoxFaviconCache()
        const cachedPageIcon = cache.pages[normalized]?.icon
        if (cachedPageIcon && isCacheableFaviconUrl(cachedPageIcon) && !failedSources.includes(cachedPageIcon)) {
          return cachedPageIcon
        }
      } catch {
        // Cache read failures must not prevent origin fallback.
      }
    }

    // 4. Load remote images through <img>, not fetch: image embedding needs neither
    // CORS response headers nor broad host permissions. No third-party proxy.
    if (!failedSources.includes(src)) return src

    // 5. Same-origin open tab fallback only after /favicon.ico has failed.
    const sameOriginTab = usableTabs.find(tab => getTabOrigin(tab.url) === origin)
    if (sameOriginTab) return sameOriginTab.favIconUrl

    // 6. Origin-level local cache fallback (normal windows only, after /favicon.ico failed).
    if (!inIncognito) {
      try {
        cache ??= await readFirefoxFaviconCache()
        const cachedOriginIcon = cache.origins[origin]?.icon
        if (cachedOriginIcon && isCacheableFaviconUrl(cachedOriginIcon) && !failedSources.includes(cachedOriginIcon)) {
          return cachedOriginIcon
        }
      } catch {
        // Ignore cache read errors and fall back to initials.
      }
    }

    return null
  }
  if (failedSources.includes(src)) return null
  let bytes: Uint8Array
  try {
    bytes = await readFaviconBytes(src)
  } catch {
    return null
  }

  try {
    defaultFaviconBytes ??= readFaviconBytes(getDefaultIconUrl(MISSING_FAVICON_PAGE))
    return matchesDefaultFavicon(bytes, await defaultFaviconBytes) ? null : src
  } catch {
    // If the reference image is unavailable, keep the favicon we did load.
    return src
  }
}

export function getFaviconInitial(title: string): string {
  const firstLetter = title.match(/[\p{L}\p{N}]/u)?.[0]
  return firstLetter ? Array.from(firstLetter.toLocaleUpperCase())[0] : '?'
}
