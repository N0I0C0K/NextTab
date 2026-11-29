import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActivitySnapshot } from '@/utils/page-activity/model'
import {
  buildPopupGlobalSearchResults,
  buildPopupRecentPages,
  buildPopupRelatedPages,
  buildPopupSitePages,
  mergeContextAndSitePages,
  openPopupPage,
  popupHost,
  previewPopupSitePages,
  type PopupPage,
} from './popup-pages'

const tab = (id: number, url: string, extra: Partial<chrome.tabs.Tab> = {}) =>
  ({ id, url, windowId: 1, index: id, incognito: false, ...extra }) as chrome.tabs.Tab
const current = tab(1, 'https://github.com/project')
const history = (url: string, time = 1, title?: string) =>
  ({ id: url, url, title, lastVisitTime: time }) as chrome.history.HistoryItem
const plain = { ctrlKey: false, metaKey: false, shiftKey: false }
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('popup site pages', () => {
  it('matches exact hostnames, excludes the current tab and isolates private tabs', () => {
    const tabs = [
      current,
      tab(2, 'http://github.com:8080/issues'),
      tab(3, 'https://docs.github.com/issues'),
      tab(4, 'https://github.com.evil.test/'),
      tab(5, 'https://github.com/private', { incognito: true }),
      tab(6, 'https://github.com/issues'),
    ]
    const result = buildPopupSitePages(current, tabs, [])
    expect(result.opened.map(page => page.tabId)).toEqual([2, 6])
    expect(popupHost('chrome://extensions')).toBeNull()
    expect(popupHost('https://user:password@github.com')).toBeNull()
  })
  it('keeps duplicate real tabs and complete query/fragment URLs while removing open/current history', () => {
    const a = 'https://github.com/issues?q=a#top'
    const b = 'https://github.com/issues?q=b'
    const result = buildPopupSitePages(
      current,
      [tab(2, a), tab(3, a, { windowId: 2 })],
      [history(current.url!), history(a), history(b, 20), history(b, 10), history('https://docs.github.com/nope', 30)],
    )
    expect(result.opened.map(page => page.id)).toEqual(['tab:2', 'tab:3'])
    expect(result.recent.map(page => page.url)).toEqual([b])
  })
  it('never includes normal history in private contexts', () => {
    const privateCurrent = tab(1, current.url!, { incognito: true })
    const result = buildPopupSitePages(
      privateCurrent,
      [tab(2, 'https://github.com/secret', { incognito: true }), tab(3, 'https://github.com/normal')],
      [history('https://github.com/history')],
    )
    expect(result.opened.map(page => page.tabId)).toEqual([2])
    expect(result.recent).toEqual([])
  })
  it('reserves preview space for both sources and fills missing sources to four', () => {
    const pages = Array.from({ length: 8 }, (_, index) => ({
      id: String(index),
      title: 'Page',
      url: `https://github.com/${index}`,
    }))
    expect(previewPopupSitePages(pages.slice(0, 4), pages.slice(4))).toEqual([pages[0], pages[1], pages[4], pages[5]])
    expect(previewPopupSitePages(pages, [])).toHaveLength(4)
    expect(previewPopupSitePages([], pages)).toHaveLength(4)
    expect(previewPopupSitePages(pages.slice(0, 1), pages.slice(1))).toHaveLength(4)
  })
  it('revalidates a target before activating it and focusing its actual window', async () => {
    const actual = tab(2, 'https://github.com/issues', { windowId: 9 })
    const update = vi.fn().mockResolvedValue(actual)
    const focus = vi.fn().mockResolvedValue({})
    vi.stubGlobal('chrome', {
      extension: {},
      tabs: { get: vi.fn().mockResolvedValue(actual), update },
      windows: { update: focus },
    })
    await openPopupPage({ id: 'tab:2', tabId: 2, title: 'Issues', url: actual.url! }, current, plain)
    expect(update).toHaveBeenCalledWith(2, { active: true })
    expect(focus).toHaveBeenCalledWith(9, { focused: true })
  })
  it('allows switching to cross-site open tabs while enforcing incognito and URL revalidation', async () => {
    const crossSite = tab(7, 'https://linear.app/issue/42', { windowId: 3 })
    const update = vi.fn().mockResolvedValue(crossSite)
    const focus = vi.fn().mockResolvedValue({})
    vi.stubGlobal('chrome', {
      extension: {},
      tabs: { get: vi.fn().mockResolvedValue(crossSite), update },
      windows: { update: focus },
    })
    await openPopupPage({ id: 'related:tab:7', tabId: 7, title: 'Linear', url: crossSite.url! }, current, plain)
    expect(update).toHaveBeenCalledWith(7, { active: true })
    expect(focus).toHaveBeenCalledWith(3, { focused: true })
  })
  it('rejects navigated or private target tabs instead of switching to a stale result', async () => {
    const get = vi.fn().mockResolvedValue(tab(2, 'https://github.com/different'))
    const update = vi.fn()
    vi.stubGlobal('chrome', { extension: {}, tabs: { get, update } })
    const page = { id: 'tab:2', tabId: 2, title: 'Issues', url: 'https://github.com/issues' }
    await expect(openPopupPage(page, current, plain)).rejects.toThrow('Tab changed')
    get.mockResolvedValue(tab(2, page.url, { pendingUrl: 'https://github.com/navigating' }))
    await expect(openPopupPage(page, current, plain)).rejects.toThrow('Tab changed')
    get.mockResolvedValue(tab(2, page.url, { incognito: true }))
    await expect(openPopupPage(page, current, plain)).rejects.toThrow('Tab changed')
    expect(update).not.toHaveBeenCalled()
  })
  it('opens saved/history pages in new tabs and preserves window and adjacent-tab shortcuts', async () => {
    const createTab = vi.fn().mockResolvedValue({})
    const createWindow = vi.fn().mockResolvedValue({})
    vi.stubGlobal('chrome', {
      extension: {},
      tabs: { create: createTab, get: vi.fn().mockResolvedValue({ ...current, index: 8 }) },
      windows: { create: createWindow },
    })
    const page = { id: 'saved:1', title: 'Saved', url: 'https://example.com/?q=1#section' }
    await openPopupPage(page, current, plain)
    expect(createTab).toHaveBeenLastCalledWith({ url: page.url, active: true, windowId: 1 })
    await openPopupPage(page, current, { ...plain, ctrlKey: true, shiftKey: true })
    expect(createTab).toHaveBeenLastCalledWith({ url: page.url, active: true, windowId: 1, index: 9 })
    await openPopupPage(page, { ...current, incognito: true }, { ...plain, shiftKey: true })
    expect(createWindow).toHaveBeenLastCalledWith({ url: page.url, focused: true, incognito: true })
  })
})

describe('popup L2 context, MRU, and global search', () => {
  const now = 1_700_000_000_000
  const snapshot: ActivitySnapshot = {
    now,
    activeViewId: 'v3',
    bytes: 512,
    pages: [
      { id: 1, key: 'https://github.com/project', url: 'https://github.com/project', title: 'Project' },
      { id: 2, key: 'https://linear.app/issue/42', url: 'https://linear.app/issue/42', title: 'Linear 42' },
      { id: 3, key: 'https://docs.example/spec', url: 'https://docs.example/spec', title: 'Spec Doc' },
    ],
    events: [
      { id: 1, viewId: 'v1', pageId: 1, type: 'enter', at: now - 30_000, source: 'tab', tabId: 1, windowId: 1 },
      { id: 2, viewId: 'v1', pageId: 1, type: 'leave', at: now - 25_000, source: 'tab', tabId: 1, windowId: 1 },
      { id: 3, viewId: 'v2', pageId: 2, type: 'enter', at: now - 24_000, source: 'tab', tabId: 7, windowId: 2 },
      { id: 4, viewId: 'v2', pageId: 2, type: 'leave', at: now - 12_000, source: 'tab', tabId: 7, windowId: 2 },
      { id: 5, viewId: 'v3', pageId: 1, type: 'enter', at: now - 11_000, source: 'tab', tabId: 1, windowId: 1 },
      { id: 6, viewId: 'v4', pageId: 3, type: 'enter', at: now - 90_000, source: 'tab', tabId: 99, windowId: 1 },
      { id: 7, viewId: 'v4', pageId: 3, type: 'leave', at: now - 60_000, source: 'tab', tabId: 99, windowId: 1 },
    ],
  }

  it('builds dismissable related pages, respects dismissed relations, and isolates incognito', () => {
    const linearTab = tab(7, 'https://linear.app/issue/42', { windowId: 2 })
    const openerTab = tab(8, 'https://figma.com/file/1', { openerTabId: 1 })
    const allTabs = [current, linearTab, openerTab]

    const built = buildPopupRelatedPages(snapshot, current, allTabs, { dismissedRelations: [] }, { now })
    expect(built.anchorKey).toBe('https://github.com/project')
    expect(built.pages.map(p => [p.url, p.relatedReason, p.dismissable, p.host, p.tabId])).toEqual([
      ['https://figma.com/file/1', 'opener', true, 'figma.com', 8],
      ['https://linear.app/issue/42', 'behavior', true, 'linear.app', 7],
      ['https://docs.example/spec', 'behavior', true, 'docs.example', undefined],
    ])

    const afterDismiss = buildPopupRelatedPages(
      snapshot,
      current,
      allTabs,
      {
        dismissedRelations: [
          { anchorKey: 'https://github.com/project', candidateKey: 'https://linear.app/issue/42', at: now },
        ],
      },
      { now },
    )
    expect(afterDismiss.pages.map(p => p.url)).toEqual(['https://figma.com/file/1', 'https://docs.example/spec'])

    const privateCurrent = tab(1, current.url!, { incognito: true })
    const privateOpener = tab(9, 'https://secret.example/doc', { incognito: true, openerTabId: 1 })
    const privateBuilt = buildPopupRelatedPages(
      snapshot,
      privateCurrent,
      [privateCurrent, linearTab, privateOpener],
      { dismissedRelations: [] },
      { now },
    )
    expect(privateBuilt.pages.map(p => [p.url, p.dismissable])).toEqual([['https://secret.example/doc', false]])
  })

  it('merges related context with deduplicated same-site pages and fills preview up to four', () => {
    const related: PopupPage[] = [
      { id: 'related:tab:7', tabId: 7, title: 'Linear', url: 'https://linear.app/issue/42', source: 'related' },
      { id: 'related:tab:2', tabId: 2, title: 'Same Tab', url: 'https://github.com/issues', source: 'related' },
    ]
    const opened: PopupPage[] = [
      { id: 'tab:2', tabId: 2, title: 'Same Tab', url: 'https://github.com/issues', source: 'tab' },
      { id: 'tab:3', tabId: 3, title: 'PR', url: 'https://github.com/pulls', source: 'tab' },
    ]
    const recent: PopupPage[] = [
      {
        id: 'history:https://linear.app/issue/42',
        title: 'Dup',
        url: 'https://linear.app/issue/42',
        source: 'history',
      },
      { id: 'history:https://github.com/wiki', title: 'Wiki', url: 'https://github.com/wiki', source: 'history' },
      {
        id: 'history:https://github.com/releases',
        title: 'Releases',
        url: 'https://github.com/releases',
        source: 'history',
      },
    ]
    const merged = mergeContextAndSitePages(related, opened, recent)
    expect(merged.contextAndSitePages.map(p => p.id)).toEqual([
      'related:tab:7',
      'related:tab:2',
      'tab:3',
      'history:https://github.com/wiki',
      'history:https://github.com/releases',
    ])
    expect(merged.contextPreview.map(p => p.id)).toEqual([
      'related:tab:7',
      'related:tab:2',
      'tab:3',
      'history:https://github.com/wiki',
    ])
  })

  it('builds MRU recent switch pages even on hostless tabs and stays empty in incognito', () => {
    const newtab = tab(100, 'chrome://newtab/')
    const linearTab = tab(7, 'https://linear.app/issue/42', { windowId: 2 })
    const mru = buildPopupRecentPages(snapshot, newtab, [newtab, current, linearTab], { now })
    expect(mru.map(p => [p.url, p.tabId, p.source])).toEqual([
      ['https://github.com/project', 1, 'recent'],
      ['https://linear.app/issue/42', 7, 'recent'],
      ['https://docs.example/spec', undefined, 'recent'],
    ])
    expect(
      buildPopupRecentPages(snapshot, tab(100, 'chrome://newtab/', { incognito: true }), [linearTab], { now }),
    ).toEqual([])
  })

  it('searches across tabs, saved links, bookmarks, and history with exact-URL deduplication and incognito isolation', () => {
    const saved: PopupPage[] = [
      { id: 'saved:1', title: 'Linear Saved', url: 'https://linear.app/issue/42', source: 'saved' },
      { id: 'saved:2', title: 'Docs Home', url: 'https://docs.example/home', source: 'saved' },
    ]
    const allTabs = [
      current,
      tab(2, 'https://github.com/docs-api', { title: 'Docs API', windowId: 1 }),
      tab(3, 'https://linear.app/issue/42', { title: 'Linear Tab 1', windowId: 1 }),
      tab(4, 'https://linear.app/issue/42', { title: 'Linear Tab 2', windowId: 2 }),
      tab(5, 'https://secret.example/docs', { title: 'Private Docs', incognito: true }),
    ]
    const bookmarks = [
      { id: 'bm-folder', title: 'Docs Folder' },
      { id: 'bm-dup', title: 'Docs Dup', url: 'https://docs.example/home' },
      { id: 'bm-1', title: 'Docs Guide', url: 'https://docs.example/guide' },
    ] as chrome.bookmarks.BookmarkTreeNode[]
    const hist = [
      history(current.url!, 500, 'Current Project Docs'),
      history('https://docs.example/guide', 400, 'Docs Guide'),
      history('https://docs.example/changelog', 300, 'Docs Changelog'),
    ]

    const normal = buildPopupGlobalSearchResults({
      query: 'docs',
      current,
      allTabs,
      saved,
      siteHistory: [history('https://github.com/docs-old', 200, 'Old GitHub Docs')],
      bookmarkMatches: bookmarks,
      historyMatches: hist,
    })
    expect(normal.map(r => [r.id, r.source])).toEqual([
      ['tab:2', 'tab'],
      ['saved:2', 'saved'],
      ['bookmark:bm-1', 'bookmark'],
      ['history:https://docs.example/changelog', 'history'],
      ['history:https://github.com/docs-old', 'history'],
    ])

    // Duplicate real open tabs remain distinct
    const linearSearch = buildPopupGlobalSearchResults({
      query: 'linear',
      current,
      allTabs,
      saved,
      siteHistory: [],
    })
    expect(linearSearch.map(r => r.id)).toEqual(['tab:3', 'tab:4'])

    // Incognito never uses history or normal tabs
    const privateSearch = buildPopupGlobalSearchResults({
      query: 'docs',
      current: tab(99, 'https://github.com/project', { incognito: true }),
      allTabs,
      saved,
      siteHistory: [history('https://github.com/docs-old', 200, 'Old GitHub Docs')],
      bookmarkMatches: bookmarks,
      historyMatches: hist,
    })
    expect(privateSearch.map(r => [r.id, r.source])).toEqual([
      ['tab:5', 'tab'],
      ['saved:2', 'saved'],
      ['bookmark:bm-1', 'bookmark'],
    ])
  })
})
