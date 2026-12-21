import { normalizePageUrl } from './page-activity/model'

export const FIREFOX_FAVICON_CACHE_KEY = 'firefox-favicon-cache-v1'

export const MAX_ICON_URL_LENGTH = 32 * 1024
export const MAX_PAGE_ENTRIES = 200
export const MAX_ORIGIN_ENTRIES = 100
export const MAX_CACHE_BYTES = 1024 * 1024
export const REFRESH_SKIP_MS = 60 * 60 * 1000

export interface FirefoxFaviconCacheEntry {
  icon: string
  updatedAt: number
}

export interface FirefoxFaviconCacheData {
  pages: Record<string, FirefoxFaviconCacheEntry>
  origins: Record<string, FirefoxFaviconCacheEntry>
}

const EMPTY_CACHE: FirefoxFaviconCacheData = { pages: {}, origins: {} }

function isDataImageUrl(value: string): boolean {
  return value.toLowerCase().startsWith('data:image/')
}

export function isCacheableFaviconUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > MAX_ICON_URL_LENGTH) return false
  if (isDataImageUrl(value)) return true
  try {
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol)) return false
    if (parsed.username || parsed.password) return false
    return true
  } catch {
    return false
  }
}

function sanitizeEntries(raw: unknown): Record<string, FirefoxFaviconCacheEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const result: Record<string, FirefoxFaviconCacheEntry> = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      isCacheableFaviconUrl((entry as { icon?: unknown }).icon) &&
      typeof (entry as { updatedAt?: unknown }).updatedAt === 'number' &&
      Number.isFinite((entry as { updatedAt?: unknown }).updatedAt)
    ) {
      result[key] = {
        icon: (entry as { icon: string }).icon,
        updatedAt: (entry as { updatedAt: number }).updatedAt,
      }
    }
  }
  return result
}

function sanitizeCache(raw: unknown): FirefoxFaviconCacheData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { pages: {}, origins: {} }
  }
  const obj = raw as { pages?: unknown; origins?: unknown }
  return {
    pages: sanitizeEntries(obj.pages),
    origins: sanitizeEntries(obj.origins),
  }
}

function pruneMap(entries: Record<string, FirefoxFaviconCacheEntry>, maxEntries: number): void {
  const keys = Object.keys(entries)
  if (keys.length <= maxEntries) return
  keys.sort((a, b) => entries[a].updatedAt - entries[b].updatedAt)
  const removeCount = keys.length - maxEntries
  for (let i = 0; i < removeCount; i++) {
    delete entries[keys[i]]
  }
}

function findOldestKey(entries: Record<string, FirefoxFaviconCacheEntry>): { key: string; updatedAt: number } | null {
  let oldestKey: string | undefined
  let oldestTime = Infinity
  for (const [key, entry] of Object.entries(entries)) {
    if (entry.updatedAt < oldestTime) {
      oldestTime = entry.updatedAt
      oldestKey = key
    }
  }
  return oldestKey === undefined ? null : { key: oldestKey, updatedAt: oldestTime }
}

function pruneCache(cache: FirefoxFaviconCacheData): void {
  pruneMap(cache.pages, MAX_PAGE_ENTRIES)
  pruneMap(cache.origins, MAX_ORIGIN_ENTRIES)
  while (JSON.stringify(cache).length > MAX_CACHE_BYTES) {
    const oldestPage = findOldestKey(cache.pages)
    const oldestOrigin = findOldestKey(cache.origins)
    if (!oldestPage && !oldestOrigin) break
    if (oldestPage && (!oldestOrigin || oldestPage.updatedAt <= oldestOrigin.updatedAt)) {
      delete cache.pages[oldestPage.key]
    } else if (oldestOrigin) {
      delete cache.origins[oldestOrigin.key]
    }
  }
}

function shouldSkipUpdate(existing: FirefoxFaviconCacheEntry | undefined, nextIcon: string, now: number): boolean {
  if (!existing) return false
  if (existing.icon === nextIcon && now - existing.updatedAt < REFRESH_SKIP_MS) {
    return true
  }
  // Avoid downgrading a recent local data:image/ icon to a remote http(s) URL.
  if (isDataImageUrl(existing.icon) && !isDataImageUrl(nextIcon) && now - existing.updatedAt < REFRESH_SKIP_MS) {
    return true
  }
  return false
}

let pendingRead: Promise<FirefoxFaviconCacheData> | undefined
let writeQueue: Promise<void> = Promise.resolve()

export function readFirefoxFaviconCache(): Promise<FirefoxFaviconCacheData> {
  if (chrome.extension?.inIncognitoContext || !chrome.storage?.local?.get) {
    return Promise.resolve({ pages: {}, origins: {} })
  }
  pendingRead ??= chrome.storage.local
    .get(FIREFOX_FAVICON_CACHE_KEY)
    .then(result => sanitizeCache(result?.[FIREFOX_FAVICON_CACHE_KEY]))
    .catch(() => ({ ...EMPTY_CACHE, pages: {}, origins: {} }))
    .finally(() => {
      pendingRead = undefined
    })
  return pendingRead
}

export function recordFirefoxFavicon(pageUrl: string, favIconUrl: string, now = Date.now()): Promise<void> {
  if (chrome.extension?.inIncognitoContext || !chrome.storage?.local?.get || !chrome.storage?.local?.set) {
    return Promise.resolve()
  }
  const normalized = normalizePageUrl(pageUrl)
  if (!normalized) return Promise.resolve()
  if (!isCacheableFaviconUrl(favIconUrl)) return Promise.resolve()

  let origin: string
  try {
    origin = new URL(pageUrl).origin
  } catch {
    return Promise.resolve()
  }

  const task = writeQueue.then(async () => {
    const raw = await chrome.storage.local.get(FIREFOX_FAVICON_CACHE_KEY)
    const cache = sanitizeCache(raw?.[FIREFOX_FAVICON_CACHE_KEY])

    const skipPage = shouldSkipUpdate(cache.pages[normalized], favIconUrl, now)
    const skipOrigin = shouldSkipUpdate(cache.origins[origin], favIconUrl, now)
    if (skipPage && skipOrigin) return

    if (!skipPage) {
      cache.pages[normalized] = { icon: favIconUrl, updatedAt: now }
    }
    if (!skipOrigin) {
      cache.origins[origin] = { icon: favIconUrl, updatedAt: now }
    }

    pruneCache(cache)
    await chrome.storage.local.set({ [FIREFOX_FAVICON_CACHE_KEY]: cache })
  })
  writeQueue = task.catch(() => {})
  return task.catch(() => {})
}
