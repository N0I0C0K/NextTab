import { matchesSearch, searchQuickLinks } from '@/utils/quick-link-search'
import { getRelatedPages, getRecentSwitchPages, type RelatedPageReason } from '@/utils/page-activity/context'
import { normalizePageUrl, type ActivitySnapshot } from '@/utils/page-activity/model'
import { getDismissedSet, type ContextPreferences } from '@/utils/storage/impl/contextPreferencesStorage'

export type PopupPageSource = 'saved' | 'tab' | 'history' | 'bookmark' | 'related' | 'recent'
export type PopupRelatedReason = 'group' | 'opener' | 'behavior'

export type PopupPage = {
  id: string
  title: string
  url: string
  tabId?: number
  windowId?: number
  lastVisitTime?: number
  iconUrl?: string
  source?: PopupPageSource
  canonicalKey?: string
  host?: string
  bookmarkFolder?: string
  dismissable?: boolean
  relatedReason?: PopupRelatedReason
}

const EMPTY_SNAPSHOT: ActivitySnapshot = { pages: [], events: [], activeViewId: null, now: 0, bytes: 0 }

export function popupHost(value?: string): string | null {
  try {
    const url = new URL(value ?? '')
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.hostname : null
  } catch {
    return null
  }
}

function mapRelatedReason(reason: RelatedPageReason): PopupRelatedReason {
  if (reason === 'group' || reason === 'opener') return reason
  return 'behavior'
}

/** Tabs retain their real identity; history retains full URLs, including query and fragment. */
export function buildPopupSitePages(
  current: chrome.tabs.Tab | undefined,
  tabs: chrome.tabs.Tab[],
  history: chrome.history.HistoryItem[],
): { opened: PopupPage[]; recent: PopupPage[] } {
  const host = popupHost(current?.url ?? current?.pendingUrl)
  if (!host) return { opened: [], recent: [] }
  const incognito = Boolean(current?.incognito)
  const opened = tabs
    .filter(
      tab =>
        tab.id !== undefined &&
        tab.id !== current?.id &&
        Boolean(tab.incognito) === incognito &&
        popupHost(tab.url ?? tab.pendingUrl) === host,
    )
    .sort(
      (a, b) =>
        Number(b.windowId === current?.windowId) - Number(a.windowId === current?.windowId) ||
        a.windowId - b.windowId ||
        a.index - b.index,
    )
    .map(tab => {
      const url = (tab.url ?? tab.pendingUrl)!
      return {
        id: `tab:${tab.id}`,
        tabId: tab.id,
        windowId: tab.windowId,
        iconUrl: tab.favIconUrl,
        title: tab.title || url || host,
        url,
        source: 'tab' as const,
        host: popupHost(url) ?? host,
      }
    })
  const seen = new Set([current?.url ?? current?.pendingUrl, ...opened.map(page => page.url)])
  const recent: PopupPage[] = []
  if (!incognito) {
    for (const item of [...history].sort((a, b) => (b.lastVisitTime ?? 0) - (a.lastVisitTime ?? 0))) {
      if (!item.url || popupHost(item.url) !== host || seen.has(item.url)) continue
      seen.add(item.url)
      recent.push({
        id: `history:${item.url}`,
        title: item.title || item.url,
        url: item.url,
        lastVisitTime: item.lastVisitTime,
        source: 'history',
        host: popupHost(item.url) ?? host,
      })
    }
  }
  return { opened, recent }
}

export function previewPopupSitePages(opened: PopupPage[], recent: PopupPage[]): PopupPage[] {
  const tabs = opened.slice(0, Math.max(2, 4 - recent.length))
  return [...tabs, ...recent.slice(0, 4 - tabs.length)]
}

/** Build contextually related pages for the current tab within its incognito/profile boundary. */
export function buildPopupRelatedPages(
  snapshot: ActivitySnapshot | null,
  current: chrome.tabs.Tab | undefined,
  tabs: chrome.tabs.Tab[],
  preferences: ContextPreferences,
  options?: { limit?: number; now?: number },
): { anchorKey?: string; pages: PopupPage[] } {
  if (!current) return { pages: [] }
  const incognito = Boolean(current.incognito)
  const rawAnchorUrl = current.url ?? current.pendingUrl
  const anchorKey = rawAnchorUrl ? (normalizePageUrl(rawAnchorUrl) ?? undefined) : undefined
  const dismissedKeys = anchorKey && !incognito ? getDismissedSet(preferences, anchorKey) : undefined
  const scopedTabs = tabs.filter(tab => Boolean(tab.incognito) === incognito)
  const effectiveSnapshot = incognito || !snapshot ? EMPTY_SNAPSHOT : snapshot

  const related = getRelatedPages(
    effectiveSnapshot,
    {
      url: rawAnchorUrl,
      tabId: current.id,
      groupId: current.groupId,
      openerTabId: current.openerTabId,
    },
    scopedTabs,
    {
      limit: options?.limit ?? 20,
      dismissedKeys,
      now: options?.now,
    },
  )

  return {
    anchorKey,
    pages: related.map(item => ({
      id: item.tabId !== undefined ? `related:tab:${item.tabId}` : `related:${item.canonicalKey}`,
      title: item.title,
      url: item.url,
      ...(item.tabId !== undefined ? { tabId: item.tabId } : {}),
      ...(item.windowId !== undefined ? { windowId: item.windowId } : {}),
      ...(item.lastVisitTime !== undefined ? { lastVisitTime: item.lastVisitTime } : {}),
      ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
      source: 'related',
      canonicalKey: item.canonicalKey,
      host: popupHost(item.url) ?? undefined,
      dismissable: Boolean(anchorKey && item.canonicalKey && !incognito),
      relatedReason: mapRelatedReason(item.reason),
    })),
  }
}

/** Combine cross-site related pages with deduplicated same-site tabs and history. */
export function mergeContextAndSitePages(
  relatedPages: PopupPage[],
  opened: PopupPage[],
  recent: PopupPage[],
): { contextAndSitePages: PopupPage[]; contextPreview: PopupPage[] } {
  if (!relatedPages.length) {
    return {
      contextAndSitePages: [...opened, ...recent],
      contextPreview: previewPopupSitePages(opened, recent),
    }
  }
  const relatedTabIds = new Set(relatedPages.flatMap(page => (page.tabId !== undefined ? [page.tabId] : [])))
  const relatedUrls = new Set(relatedPages.map(page => page.url))
  const remainingOpened = opened.filter(page => page.tabId === undefined || !relatedTabIds.has(page.tabId))
  const remainingRecent = recent.filter(page => !relatedUrls.has(page.url))
  const contextAndSitePages = [...relatedPages, ...remainingOpened, ...remainingRecent]
  const fallbackPreview = previewPopupSitePages(remainingOpened, remainingRecent)
  return {
    contextAndSitePages,
    contextPreview: [...relatedPages, ...fallbackPreview].slice(0, 4),
  }
}

/** Build MRU recent-switch pages from the current Profile's regular foreground activity log. */
export function buildPopupRecentPages(
  snapshot: ActivitySnapshot | null,
  current: chrome.tabs.Tab | undefined,
  tabs: chrome.tabs.Tab[],
  options?: { limit?: number; now?: number },
): PopupPage[] {
  if (current?.incognito || !snapshot) return []
  const scopedTabs = tabs.filter(tab => !tab.incognito)
  return getRecentSwitchPages(snapshot, current, scopedTabs, {
    limit: options?.limit ?? 50,
    now: options?.now,
  }).map(item => ({
    id: item.tabId !== undefined ? `recent:tab:${item.tabId}` : `recent:${item.canonicalKey}`,
    title: item.title,
    url: item.url,
    ...(item.tabId !== undefined ? { tabId: item.tabId } : {}),
    ...(item.windowId !== undefined ? { windowId: item.windowId } : {}),
    lastVisitTime: item.lastVisitTime,
    ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
    source: 'recent',
    canonicalKey: item.canonicalKey,
    host: popupHost(item.url) ?? undefined,
  }))
}

function titleMatchRank(title: string, search: string, terms: string[]): number {
  const normalized = title.toLocaleLowerCase()
  if (!search || normalized === search) return 0
  if (normalized.startsWith(search)) return 1
  if (terms.every(term => normalized.includes(term))) return 2
  return 3
}

/** Assemble global search results across open tabs, saved links, bookmarks, and history. */
export function buildPopupGlobalSearchResults(params: {
  query: string
  current?: chrome.tabs.Tab
  allTabs: chrome.tabs.Tab[]
  saved: PopupPage[]
  siteHistory: chrome.history.HistoryItem[]
  bookmarkMatches?: chrome.bookmarks.BookmarkTreeNode[]
  historyMatches?: chrome.history.HistoryItem[]
}): PopupPage[] {
  const trimmed = params.query.trim()
  if (!trimmed) return []
  const search = trimmed.toLocaleLowerCase()
  const terms = search.split(/\s+/).filter(Boolean)
  const incognito = Boolean(params.current?.incognito)
  const currentHost = popupHost(params.current?.url ?? params.current?.pendingUrl)
  const currentUrl = params.current?.url ?? params.current?.pendingUrl
  const seenUrls = new Set<string>()
  const results: PopupPage[] = []

  // 1. Open tabs across all hosts in the current profile/incognito boundary (keep duplicate real tabs distinct)
  const matchingTabs = params.allTabs
    .filter(tab => {
      if (tab.id === undefined || tab.id === params.current?.id) return false
      if (Boolean(tab.incognito) !== incognito) return false
      const url = tab.url ?? tab.pendingUrl
      return Boolean(url && matchesSearch(trimmed, tab.title ?? '', url))
    })
    .sort((a, b) => {
      const aUrl = (a.url ?? a.pendingUrl)!
      const bUrl = (b.url ?? b.pendingUrl)!
      const aSameSite = currentHost ? Number(popupHost(aUrl) === currentHost) : 0
      const bSameSite = currentHost ? Number(popupHost(bUrl) === currentHost) : 0
      if (aSameSite !== bSameSite) return bSameSite - aSameSite
      const aSameWindow = Number(a.windowId === params.current?.windowId)
      const bSameWindow = Number(b.windowId === params.current?.windowId)
      if (aSameWindow !== bSameWindow) return bSameWindow - aSameWindow
      const aRank = titleMatchRank(a.title ?? '', search, terms)
      const bRank = titleMatchRank(b.title ?? '', search, terms)
      if (aRank !== bRank) return aRank - bRank
      return a.windowId - b.windowId || a.index - b.index
    })

  for (const tab of matchingTabs) {
    const url = (tab.url ?? tab.pendingUrl)!
    seenUrls.add(url)
    results.push({
      id: `tab:${tab.id}`,
      tabId: tab.id,
      windowId: tab.windowId,
      iconUrl: tab.favIconUrl,
      title: tab.title || url,
      url,
      source: 'tab',
      host: popupHost(url) ?? undefined,
    })
  }

  // 2. Saved quick links
  for (const item of searchQuickLinks(params.saved, trimmed)) {
    if (seenUrls.has(item.url)) continue
    seenUrls.add(item.url)
    results.push({
      ...item,
      source: 'saved',
      host: popupHost(item.url) ?? undefined,
    })
  }

  // 3. Bookmarks
  for (const node of params.bookmarkMatches ?? []) {
    if (!node.url || !matchesSearch(trimmed, node.title ?? '', node.url)) continue
    if (seenUrls.has(node.url)) continue
    seenUrls.add(node.url)
    results.push({
      id: `bookmark:${node.id}`,
      title: node.title || node.url,
      url: node.url,
      source: 'bookmark',
      host: popupHost(node.url) ?? undefined,
    })
  }

  // 4. History (never in incognito; never duplicate current tab's exact URL)
  if (!incognito) {
    const historyByUrl = new Map<string, chrome.history.HistoryItem>()
    for (const item of [...params.siteHistory, ...(params.historyMatches ?? [])]) {
      if (!item.url || item.url === currentUrl || seenUrls.has(item.url)) continue
      if (!matchesSearch(trimmed, item.title ?? '', item.url)) continue
      const prev = historyByUrl.get(item.url)
      if (!prev || (item.lastVisitTime ?? 0) > (prev.lastVisitTime ?? 0)) {
        historyByUrl.set(item.url, item)
      }
    }
    const sortedHistory = [...historyByUrl.values()].sort((a, b) => (b.lastVisitTime ?? 0) - (a.lastVisitTime ?? 0))
    for (const item of sortedHistory) {
      const url = item.url!
      seenUrls.add(url)
      results.push({
        id: `history:${url}`,
        title: item.title || url,
        url,
        lastVisitTime: item.lastVisitTime,
        source: 'history',
        host: popupHost(url) ?? undefined,
      })
    }
  }

  return results
}

export async function openPopupPage(
  page: PopupPage,
  current: chrome.tabs.Tab | undefined,
  modifiers: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
): Promise<void> {
  const incognito = current?.incognito ?? chrome.extension.inIncognitoContext
  const modified = modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey
  if (page.tabId !== undefined && !modified) {
    const tab = await chrome.tabs.get(page.tabId)
    if (
      Boolean(tab.incognito) !== Boolean(incognito) ||
      (tab.pendingUrl !== undefined && tab.pendingUrl !== page.url) ||
      (tab.url ?? tab.pendingUrl) !== page.url
    )
      throw new Error('Tab changed')
    await chrome.tabs.update(tab.id!, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
  } else if (modifiers.shiftKey && !modifiers.ctrlKey && !modifiers.metaKey) {
    await chrome.windows.create({ url: page.url, focused: true, incognito })
  } else {
    const nextToCurrent = modifiers.shiftKey && (modifiers.ctrlKey || modifiers.metaKey)
    // Revalidate the opener's position for the adjacent-tab shortcut.
    const opener = nextToCurrent && current?.id !== undefined ? await chrome.tabs.get(current.id) : undefined
    await chrome.tabs.create({
      url: page.url,
      active: true,
      ...(current?.windowId !== undefined ? { windowId: current.windowId } : {}),
      ...(opener ? { index: opener.index + 1 } : {}),
    })
  }
}
