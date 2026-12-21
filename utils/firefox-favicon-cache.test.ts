import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FIREFOX_FAVICON_CACHE_KEY,
  MAX_CACHE_BYTES,
  MAX_ICON_URL_LENGTH,
  MAX_ORIGIN_ENTRIES,
  MAX_PAGE_ENTRIES,
  REFRESH_SKIP_MS,
  isCacheableFaviconUrl,
  readFirefoxFaviconCache,
  recordFirefoxFavicon,
} from './firefox-favicon-cache'

function createMemoryStorage() {
  const data: Record<string, unknown> = {}
  const get = vi.fn(async (key?: string | string[] | null) => {
    if (typeof key === 'string') return { [key]: data[key] }
    return { ...data }
  })
  const set = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(data, items)
  })
  return { data, get, set }
}

function stubChrome(storage: ReturnType<typeof createMemoryStorage> | undefined, incognito = false) {
  vi.stubGlobal('chrome', {
    extension: { inIncognitoContext: incognito },
    ...(storage ? { storage: { local: storage } } : {}),
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('firefox-favicon-cache', () => {
  it('validates cacheable favicon URLs strictly', () => {
    expect(isCacheableFaviconUrl('data:image/png;base64,AAAA')).toBe(true)
    expect(isCacheableFaviconUrl('DATA:IMAGE/svg+xml;utf8,<svg/>')).toBe(true)
    expect(isCacheableFaviconUrl('https://site.example/icon.png')).toBe(true)
    expect(isCacheableFaviconUrl('http://site.example/favicon.ico')).toBe(true)

    expect(isCacheableFaviconUrl('')).toBe(false)
    expect(isCacheableFaviconUrl(undefined)).toBe(false)
    expect(isCacheableFaviconUrl('data:text/html,<h1>x</h1>')).toBe(false)
    expect(isCacheableFaviconUrl('javascript:alert(1)')).toBe(false)
    expect(isCacheableFaviconUrl('moz-extension://id/icon.png')).toBe(false)
    expect(isCacheableFaviconUrl('about:config')).toBe(false)
    expect(isCacheableFaviconUrl('file:///tmp/icon.png')).toBe(false)
    expect(isCacheableFaviconUrl('https://user:pass@site.example/icon.png')).toBe(false)
    expect(isCacheableFaviconUrl(`data:image/png;base64,${'a'.repeat(MAX_ICON_URL_LENGTH)}`)).toBe(false)
  })

  it('returns empty cache safely when storage is unavailable', async () => {
    stubChrome(undefined, false)
    expect(await readFirefoxFaviconCache()).toEqual({ pages: {}, origins: {} })
    await expect(recordFirefoxFavicon('https://site.example/', 'data:image/png;base64,AA')).resolves.toBeUndefined()
  })

  it('never reads or writes cache in incognito context', async () => {
    const storage = createMemoryStorage()
    storage.data[FIREFOX_FAVICON_CACHE_KEY] = {
      pages: { 'https://site.example/': { icon: 'data:image/png;base64,AA', updatedAt: 100 } },
      origins: { 'https://site.example': { icon: 'data:image/png;base64,AA', updatedAt: 100 } },
    }
    stubChrome(storage, true)

    expect(await readFirefoxFaviconCache()).toEqual({ pages: {}, origins: {} })
    await recordFirefoxFavicon('https://site.example/secret', 'data:image/png;base64,BB', 200)
    expect(storage.get).not.toHaveBeenCalled()
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('skips redundant writes within REFRESH_SKIP_MS and prevents downgrading recent data:image/ entries', async () => {
    const storage = createMemoryStorage()
    stubChrome(storage, false)
    const dataIcon = 'data:image/png;base64,LOCAL'
    const remoteIcon = 'https://site.example/remote.png'

    await recordFirefoxFavicon('https://site.example/page?a=1', dataIcon, 1000)
    expect(storage.set).toHaveBeenCalledTimes(1)

    // Same icon within skip window -> no write
    await recordFirefoxFavicon('https://site.example/page?a=2', dataIcon, 1000 + REFRESH_SKIP_MS - 1)
    expect(storage.set).toHaveBeenCalledTimes(1)

    // Remote URL within skip window -> does not downgrade data:image/
    await recordFirefoxFavicon('https://site.example/page', remoteIcon, 1000 + REFRESH_SKIP_MS - 1)
    expect(storage.set).toHaveBeenCalledTimes(1)
    const cached = await readFirefoxFaviconCache()
    expect(cached.pages['https://site.example/page'].icon).toBe(dataIcon)

    // After skip window -> allowed to refresh
    await recordFirefoxFavicon('https://site.example/page', remoteIcon, 1000 + REFRESH_SKIP_MS + 1)
    expect(storage.set).toHaveBeenCalledTimes(2)
    expect((await readFirefoxFaviconCache()).pages['https://site.example/page'].icon).toBe(remoteIcon)
  })

  it('evicts oldest entries to respect MAX_PAGE_ENTRIES and MAX_ORIGIN_ENTRIES', async () => {
    const storage = createMemoryStorage()
    stubChrome(storage, false)

    for (let i = 0; i < MAX_PAGE_ENTRIES + 5; i++) {
      await recordFirefoxFavicon(`https://site-${i}.example/p`, `https://site-${i}.example/icon.png`, i + 1)
    }

    const cache = await readFirefoxFaviconCache()
    expect(Object.keys(cache.pages).length).toBe(MAX_PAGE_ENTRIES)
    expect(Object.keys(cache.origins).length).toBe(MAX_ORIGIN_ENTRIES)
    expect(cache.pages['https://site-0.example/p']).toBeUndefined()
    expect(cache.pages[`https://site-${MAX_PAGE_ENTRIES + 4}.example/p`]).toBeDefined()
    expect(cache.origins['https://site-0.example']).toBeUndefined()
    expect(cache.origins[`https://site-${MAX_PAGE_ENTRIES + 4}.example`]).toBeDefined()
  })

  it('evicts oldest entries when serialized size exceeds MAX_CACHE_BYTES', async () => {
    const storage = createMemoryStorage()
    stubChrome(storage, false)
    const bigIcon = `data:image/png;base64,${'A'.repeat(MAX_ICON_URL_LENGTH - 100)}`

    for (let i = 0; i < 40; i++) {
      await recordFirefoxFavicon(`https://big-${i}.example/page`, bigIcon, i + 1)
    }

    const serialized = JSON.stringify(storage.data[FIREFOX_FAVICON_CACHE_KEY])
    expect(serialized.length).toBeLessThanOrEqual(MAX_CACHE_BYTES)
    const cache = await readFirefoxFaviconCache()
    expect(cache.pages['https://big-0.example/page']).toBeUndefined()
    expect(cache.pages['https://big-39.example/page']).toBeDefined()
  })

  it('recovers writeQueue after a transient storage failure', async () => {
    const storage = createMemoryStorage()
    storage.set.mockRejectedValueOnce(new Error('Quota exceeded'))
    stubChrome(storage, false)

    await recordFirefoxFavicon('https://fail.example/', 'data:image/png;base64,FAIL', 100)
    await recordFirefoxFavicon('https://ok.example/', 'data:image/png;base64,OK', 200)

    const cache = await readFirefoxFaviconCache()
    expect(cache.pages['https://ok.example/']?.icon).toBe('data:image/png;base64,OK')
  })
})
