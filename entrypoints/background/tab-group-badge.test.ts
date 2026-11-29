import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivitySnapshot } from '@/utils/page-activity/model'
import { refreshTabGroupBadge, startTabGroupBadgeService } from './tab-group-badge'

function event<Args extends unknown[]>() {
  const listeners: Array<(...args: Args) => unknown> = []
  return {
    addListener: (listener: (...args: Args) => unknown) => listeners.push(listener),
    emit: (...args: Args) => listeners.forEach(listener => listener(...args)),
    listeners,
  }
}

function makeTab(id: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    windowId: 1,
    url,
    title: url,
    active: false,
    incognito: false,
    index: id,
    pinned: false,
    highlighted: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
    ...overrides,
  }
}

function createChromeFixture(options?: {
  inIncognitoContext?: boolean
  focusedWindow?: {
    id: number
    focused: boolean
    incognito: boolean
    state: 'normal'
    type?: 'normal' | 'popup'
  } | null
  tabs?: chrome.tabs.Tab[]
  settings?: Record<string, unknown>
  preferences?: Record<string, unknown>
  withTabGroups?: boolean
}) {
  const storageValues: Record<string, unknown> = {
    'settings-storage': options?.settings ?? { showRecentPages: true, showTabGroupSuggestions: true },
    'context-preferences-storage': options?.preferences ?? { dismissedRelations: [], dismissedGroupFingerprints: [] },
  }

  const tabs = options?.tabs ?? [
    makeTab(1, 'https://github.com/org/repo/pull/1'),
    makeTab(2, 'https://linear.app/issue/1', { openerTabId: 1 }),
  ]

  const focused =
    options && 'focusedWindow' in options
      ? options.focusedWindow
      : { id: 1, focused: true, incognito: false, state: 'normal' as const, type: 'normal' as const }

  const chromeMock = {
    extension: { inIncognitoContext: options?.inIncognitoContext ?? false },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    },
    i18n: {
      getMessage: vi.fn((key: string, subs?: string | string[]) => {
        if (key === 'extensionName') return 'NextTab'
        if (key === 'tabGroupBadgeTooltip') {
          const count = Array.isArray(subs) ? subs[0] : subs
          return `NextTab · ${count} tab group suggestions`
        }
        return ''
      }),
    },
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys]
          const result: Record<string, unknown> = {}
          for (const key of list) {
            if (key in storageValues) result[key] = storageValues[key]
          }
          return result
        }),
      },
      onChanged: event<[Record<string, { newValue?: unknown }>, string]>(),
    },
    windows: {
      getAll: vi.fn(async () => (focused ? [focused] : [])),
      onFocusChanged: event<[number]>(),
    },
    tabs: {
      query: vi.fn(async () => tabs),
      onCreated: event<[chrome.tabs.Tab]>(),
      onRemoved: event<[number]>(),
      onActivated: event<[chrome.tabs.TabActiveInfo]>(),
      onAttached: event<[number]>(),
      onDetached: event<[number]>(),
      onUpdated: event<[number, chrome.tabs.TabChangeInfo, chrome.tabs.Tab]>(),
    },
    ...(options?.withTabGroups === false
      ? {}
      : {
          tabGroups: {
            query: vi.fn(async () => []),
            onUpdated: event<[chrome.tabGroups.TabGroup]>(),
            onRemoved: event<[chrome.tabGroups.TabGroup]>(),
          },
        }),
  }

  return { chromeMock, storageValues }
}

const emptySnapshot: ActivitySnapshot = {
  pages: [],
  events: [],
  activeViewId: null,
  now: Date.UTC(2026, 10, 28, 12, 0, 0),
  bytes: 0,
}

describe('tab group soft-dot badge service', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('sets soft-dot badge when suggestions exist', async () => {
    const { chromeMock } = createChromeFixture()
    vi.stubGlobal('chrome', chromeMock)
    const store = { snapshot: vi.fn(async () => emptySnapshot) }

    await refreshTabGroupBadge({ store, now: () => emptySnapshot.now })

    expect(store.snapshot).toHaveBeenCalledWith(emptySnapshot.now, null)
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: '•' })
    expect(chromeMock.action.setBadgeBackgroundColor).toHaveBeenCalledWith({ color: '#5b82b8' })
    expect(chromeMock.action.setBadgeTextColor).toHaveBeenCalledWith({ color: '#ffffff' })
    expect(chromeMock.action.setTitle).toHaveBeenCalledWith({ title: 'NextTab · 1 tab group suggestions' })
  })

  it('clears the badge when there are 0 suggestions or suggestions are dismissed', async () => {
    const { chromeMock, storageValues } = createChromeFixture({
      tabs: [makeTab(1, 'https://github.com/a')],
    })
    vi.stubGlobal('chrome', chromeMock)
    const store = { snapshot: vi.fn(async () => emptySnapshot) }

    await refreshTabGroupBadge({ store, now: () => emptySnapshot.now })
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: '' })
    expect(chromeMock.action.setTitle).toHaveBeenCalledWith({ title: 'NextTab' })

    // Dismissed suggestion also clears the badge
    const { chromeMock: dismissedMock } = createChromeFixture({
      preferences: {
        dismissedRelations: [],
        dismissedGroupFingerprints: [
          { fingerprint: 'create:https://github.com/org/repo/pull/1|https://linear.app/issue/1', at: 1000 },
        ],
      },
    })
    vi.stubGlobal('chrome', dismissedMock)
    await refreshTabGroupBadge({ store, now: () => emptySnapshot.now })
    expect(dismissedMock.action.setBadgeText).toHaveBeenCalledWith({ text: '' })
    expect(storageValues).toBeDefined()
  })

  it.each([
    ['showTabGroupSuggestions disabled', { settings: { showRecentPages: true, showTabGroupSuggestions: false } }],
    ['showRecentPages disabled', { settings: { showRecentPages: false, showTabGroupSuggestions: true } }],
    [
      'incognito focused window',
      { focusedWindow: { id: 9, focused: true, incognito: true, state: 'normal' as const, type: 'normal' as const } },
    ],
    ['no focused window', { focusedWindow: null }],
  ])('clears the badge when %s', async (_label, overrides) => {
    const { chromeMock } = createChromeFixture(overrides)
    vi.stubGlobal('chrome', chromeMock)
    const store = { snapshot: vi.fn(async () => emptySnapshot) }

    await refreshTabGroupBadge({ store, now: () => emptySnapshot.now })

    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: '' })
    expect(chromeMock.action.setTitle).toHaveBeenCalledWith({ title: 'NextTab' })
  })

  it('does nothing in incognito background context', async () => {
    const { chromeMock } = createChromeFixture({ inIncognitoContext: true })
    vi.stubGlobal('chrome', chromeMock)
    const store = { snapshot: vi.fn(async () => emptySnapshot) }

    startTabGroupBadgeService({ store })
    await refreshTabGroupBadge({ store })

    expect(chromeMock.action.setBadgeText).not.toHaveBeenCalled()
    expect(store.snapshot).not.toHaveBeenCalled()
  })

  it('debounces refreshes across tab, group, and storage events even without chrome.tabGroups', async () => {
    const { chromeMock } = createChromeFixture({ withTabGroups: false })
    vi.stubGlobal('chrome', chromeMock)
    const store = { snapshot: vi.fn(async () => emptySnapshot) }

    startTabGroupBadgeService({ store, now: () => emptySnapshot.now })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.snapshot).toHaveBeenCalledTimes(1)

    // Unrelated tab update (e.g., title change only) should not trigger refresh.
    chromeMock.tabs.onUpdated.emit(1, { title: 'New Title' }, makeTab(1, 'https://github.com/org/repo/pull/1'))
    await vi.advanceTimersByTimeAsync(600)
    expect(store.snapshot).toHaveBeenCalledTimes(1)

    // Burst of relevant events debounces into a single refresh.
    chromeMock.tabs.onCreated.emit(makeTab(3, 'https://example.com'))
    chromeMock.tabs.onUpdated.emit(1, { groupId: 5 }, makeTab(1, 'https://github.com/org/repo/pull/1'))
    chromeMock.storage.onChanged.emit({ 'context-preferences-storage': { newValue: {} } }, 'local')
    await vi.advanceTimersByTimeAsync(499)
    expect(store.snapshot).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(store.snapshot).toHaveBeenCalledTimes(2)
  })
})
