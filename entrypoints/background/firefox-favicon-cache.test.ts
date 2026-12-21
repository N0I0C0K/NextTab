import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FIREFOX_FAVICON_CACHE_KEY } from '@/utils/firefox-favicon-cache'
import { startFirefoxFaviconCacheService } from './firefox-favicon-cache'

function setupMockEnv({
  protocol = 'moz-extension:',
  incognito = false,
  tabs = [] as Partial<chrome.tabs.Tab>[],
} = {}) {
  let onUpdatedListener:
    ((tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void) | undefined
  const storageData: Record<string, unknown> = {}
  const storage = {
    local: {
      get: vi.fn(async (key?: string) => (key ? { [key]: storageData[key] } : { ...storageData })),
      set: vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(storageData, items)
      }),
    },
  }
  const addListener = vi.fn(
    (cb: (tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => void) => {
      onUpdatedListener = cb
    },
  )
  const query = vi.fn().mockResolvedValue(tabs)

  vi.stubGlobal('chrome', {
    runtime: { getURL: (path: string) => `${protocol}//test${path}` },
    extension: { inIncognitoContext: incognito },
    tabs: {
      query,
      onUpdated: { addListener },
    },
    storage,
  })

  return {
    storageData,
    storage,
    addListener,
    query,
    triggerUpdate(tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: Partial<chrome.tabs.Tab>) {
      onUpdatedListener?.(tabId, changeInfo, tab as chrome.tabs.Tab)
    },
  }
}

async function flushPromises() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('startFirefoxFaviconCacheService', () => {
  it('does nothing on Chrome extensions', () => {
    const env = setupMockEnv({ protocol: 'chrome-extension:' })
    startFirefoxFaviconCacheService()
    expect(env.addListener).not.toHaveBeenCalled()
    expect(env.query).not.toHaveBeenCalled()
  })

  it('does nothing in incognito background context', () => {
    const env = setupMockEnv({ incognito: true })
    startFirefoxFaviconCacheService()
    expect(env.addListener).not.toHaveBeenCalled()
    expect(env.query).not.toHaveBeenCalled()
  })

  it('seeds normal non-discarded tabs and ignores incognito/discarded tabs on startup', async () => {
    const env = setupMockEnv({
      tabs: [
        {
          url: 'https://normal.example/doc',
          favIconUrl: 'data:image/png;base64,NORM',
          incognito: false,
          discarded: false,
        },
        {
          url: 'https://discarded.example/doc',
          favIconUrl: 'data:image/png;base64,DISC',
          incognito: false,
          discarded: true,
        },
        {
          url: 'https://private.example/doc',
          favIconUrl: 'data:image/png;base64,PRIV',
          incognito: true,
          discarded: false,
        },
      ],
    })

    startFirefoxFaviconCacheService()
    await flushPromises()

    const cache = env.storageData[FIREFOX_FAVICON_CACHE_KEY] as {
      pages: Record<string, { icon: string }>
    }
    expect(cache.pages['https://normal.example/doc']?.icon).toBe('data:image/png;base64,NORM')
    expect(cache.pages['https://discarded.example/doc']).toBeUndefined()
    expect(cache.pages['https://private.example/doc']).toBeUndefined()
  })

  it('caches normal tab updates on favIconUrl change or load complete and skips incognito tabs', async () => {
    const env = setupMockEnv()
    startFirefoxFaviconCacheService()

    env.triggerUpdate(
      1,
      { favIconUrl: 'data:image/png;base64,ICON1' },
      { url: 'https://app.example/a?x=1', favIconUrl: 'data:image/png;base64,ICON1', incognito: false },
    )
    env.triggerUpdate(
      2,
      { status: 'complete' },
      { url: 'https://app.example/b', favIconUrl: 'data:image/png;base64,ICON2', incognito: false },
    )
    env.triggerUpdate(
      3,
      { status: 'complete', favIconUrl: 'data:image/png;base64,PRIV' },
      { url: 'https://secret.example/', favIconUrl: 'data:image/png;base64,PRIV', incognito: true },
    )
    env.triggerUpdate(
      4,
      { status: 'loading' },
      { url: 'https://loading.example/', favIconUrl: 'data:image/png;base64,LOAD', incognito: false },
    )
    await flushPromises()

    const cache = env.storageData[FIREFOX_FAVICON_CACHE_KEY] as {
      pages: Record<string, { icon: string }>
    }
    expect(cache.pages['https://app.example/a']?.icon).toBe('data:image/png;base64,ICON1')
    expect(cache.pages['https://app.example/b']?.icon).toBe('data:image/png;base64,ICON2')
    expect(cache.pages['https://secret.example/']).toBeUndefined()
    expect(cache.pages['https://loading.example/']).toBeUndefined()
  })
})
