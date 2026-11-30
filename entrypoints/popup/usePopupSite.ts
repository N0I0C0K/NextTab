import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ACTIVITY_SNAPSHOT_MESSAGE, type ActivitySnapshot } from '@/utils/page-activity/model'
import { buildPopupGlobalSearchResults, popupHost, type PopupPage } from './popup-pages'

export type DeletedHistoryTracker = {
  all: boolean
  urls: ReadonlySet<string>
  version: number
}

type SiteState = {
  current?: chrome.tabs.Tab
  tabs: chrome.tabs.Tab[]
  history: chrome.history.HistoryItem[]
  snapshot: ActivitySnapshot | null
  deletedHistory: DeletedHistoryTracker
  loading: boolean
  contextError: boolean
  tabsError: boolean
  historyError: boolean
}

const EMPTY_DELETED: DeletedHistoryTracker = { all: false, urls: new Set(), version: 0 }

export function usePopupSite() {
  const [reload, setReload] = useState(0)
  const [state, setState] = useState<SiteState>({
    tabs: [],
    history: [],
    snapshot: null,
    deletedHistory: EMPTY_DELETED,
    loading: true,
    contextError: false,
    tabsError: false,
    historyError: false,
  })
  useEffect(() => {
    let cancelled = false
    let allDeleted = false
    const deletedUrls = new Set<string>()
    const removedTabs = new Set<number>()
    const updatedTabs = new Map<number, chrome.tabs.Tab>()
    const onRemoved = (id: number) => {
      removedTabs.add(id)
      setState(previous => ({ ...previous, tabs: previous.tabs.filter(tab => tab.id !== id) }))
    }
    const onUpdated = (id: number, _change: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
      updatedTabs.set(id, tab)
      setState(previous => ({ ...previous, tabs: previous.tabs.map(item => (item.id === id ? tab : item)) }))
    }
    const onHistoryRemoved = (event: chrome.history.RemovedResult) => {
      if (event.allHistory) allDeleted = true
      for (const url of event.urls ?? []) deletedUrls.add(url)
      setState(previous => ({
        ...previous,
        deletedHistory: {
          all: allDeleted,
          urls: new Set(deletedUrls),
          version: previous.deletedHistory.version + 1,
        },
        history: allDeleted ? [] : previous.history.filter(item => !deletedUrls.has(item.url ?? '')),
      }))
    }
    chrome.tabs.onRemoved.addListener(onRemoved)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.history.onVisitRemoved.addListener(onHistoryRemoved)
    setState(previous => ({ ...previous, loading: true }))
    void (async () => {
      try {
        const [current] = await chrome.tabs.query({ active: true, currentWindow: true })
        if (cancelled) return
        setState(previous => ({ ...previous, current, contextError: false }))
        const host = popupHost(current?.url ?? current?.pendingUrl)
        const incognito = Boolean(current?.incognito)
        const snapshotPromise: Promise<ActivitySnapshot | null> =
          incognito || !chrome.runtime?.sendMessage
            ? Promise.resolve(null)
            : chrome.runtime
                .sendMessage({
                  type: ACTIVITY_SNAPSHOT_MESSAGE,
                  incognito,
                })
                .then(value =>
                  value && Array.isArray(value.pages) && Array.isArray(value.events)
                    ? (value as ActivitySnapshot)
                    : null,
                )
                .catch(() => null)

        const [tabs, history, snapshot] = await Promise.allSettled([
          chrome.tabs.query({}),
          !host || incognito
            ? Promise.resolve([])
            : chrome.history.search({
                text: host,
                startTime: Date.now() - 30 * 86_400_000,
                maxResults: 1000,
              }),
          snapshotPromise,
        ])
        if (cancelled) return
        setState(previous => ({
          ...previous,
          tabs:
            tabs.status === 'fulfilled'
              ? tabs.value.filter(tab => !removedTabs.has(tab.id!)).map(tab => updatedTabs.get(tab.id!) ?? tab)
              : previous.tabs,
          history:
            history.status === 'fulfilled'
              ? allDeleted
                ? []
                : history.value.filter(item => !deletedUrls.has(item.url ?? ''))
              : previous.history,
          snapshot: incognito ? null : snapshot.status === 'fulfilled' ? snapshot.value : null,
          tabsError: tabs.status === 'rejected',
          historyError: history.status === 'rejected',
          loading: false,
        }))
      } catch {
        if (!cancelled) setState(previous => ({ ...previous, loading: false, contextError: true }))
      }
    })()
    return () => {
      cancelled = true
      chrome.tabs.onRemoved.removeListener(onRemoved)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.history.onVisitRemoved.removeListener(onHistoryRemoved)
    }
  }, [reload])
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const refreshTabs = useCallback(async () => {
    try {
      const nextTabs = await chrome.tabs.query({})
      if (mountedRef.current) {
        setState(previous => ({ ...previous, tabs: nextTabs, tabsError: false }))
      }
    } catch {
      // Retain existing tabs if refresh fails
    }
  }, [])
  return { ...state, refreshTabs, retry: () => setReload(value => value + 1) }
}

const GLOBAL_SEARCH_DEBOUNCE_MS = 150

/**
 * Provide immediate synchronous global search across open tabs, saved links, and loaded site history,
 * enriched with debounced async bookmark and global history search with stale-response cancellation.
 */
export function usePopupGlobalSearch(
  query: string,
  current: chrome.tabs.Tab | undefined,
  allTabs: chrome.tabs.Tab[],
  saved: PopupPage[],
  siteHistory: chrome.history.HistoryItem[],
  deletedHistory: DeletedHistoryTracker = EMPTY_DELETED,
): { results: PopupPage[]; loading: boolean } {
  const trimmed = query.trim()
  const incognito = Boolean(current?.incognito)
  const requestIdRef = useRef(0)
  const [asyncState, setAsyncState] = useState<{
    query: string
    bookmarks: chrome.bookmarks.BookmarkTreeNode[]
    history: chrome.history.HistoryItem[]
    loading: boolean
  }>({
    query: '',
    bookmarks: [],
    history: [],
    loading: false,
  })

  useEffect(() => {
    const requestId = ++requestIdRef.current
    if (!trimmed) {
      setAsyncState({ query: '', bookmarks: [], history: [], loading: false })
      return
    }
    setAsyncState(previous => ({
      query: trimmed,
      bookmarks: previous.query === trimmed ? previous.bookmarks : [],
      history: previous.query === trimmed ? previous.history : [],
      loading: true,
    }))
    let cancelled = false
    const timer = window.setTimeout(() => {
      void (async () => {
        const bookmarkPromise = chrome.bookmarks?.search
          ? chrome.bookmarks.search(trimmed)
          : Promise.resolve<chrome.bookmarks.BookmarkTreeNode[]>([])
        const historyPromise =
          !incognito && chrome.history?.search
            ? chrome.history.search({
                text: trimmed,
                startTime: Date.now() - 30 * 86_400_000,
                maxResults: 100,
              })
            : Promise.resolve<chrome.history.HistoryItem[]>([])

        const [bookmarksResult, historyResult] = await Promise.allSettled([bookmarkPromise, historyPromise])
        if (cancelled || requestIdRef.current !== requestId) return
        setAsyncState({
          query: trimmed,
          bookmarks: bookmarksResult.status === 'fulfilled' ? bookmarksResult.value : [],
          history: historyResult.status === 'fulfilled' ? historyResult.value : [],
          loading: false,
        })
      })()
    }, GLOBAL_SEARCH_DEBOUNCE_MS)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [trimmed, incognito])

  const filteredSiteHistory = useMemo(
    () => (deletedHistory.all ? [] : siteHistory.filter(item => !deletedHistory.urls.has(item.url ?? ''))),
    [siteHistory, deletedHistory],
  )

  const filteredAsyncHistory = useMemo(() => {
    if (asyncState.query !== trimmed || deletedHistory.all) return []
    return asyncState.history.filter(item => !deletedHistory.urls.has(item.url ?? ''))
  }, [asyncState.query, asyncState.history, trimmed, deletedHistory])

  const activeBookmarks = useMemo(
    () => (asyncState.query === trimmed ? asyncState.bookmarks : []),
    [asyncState.query, asyncState.bookmarks, trimmed],
  )

  const results = useMemo(
    () =>
      buildPopupGlobalSearchResults({
        query: trimmed,
        current,
        allTabs,
        saved,
        siteHistory: filteredSiteHistory,
        bookmarkMatches: activeBookmarks,
        historyMatches: filteredAsyncHistory,
      }),
    [trimmed, current, allTabs, saved, filteredSiteHistory, activeBookmarks, filteredAsyncHistory],
  )

  return {
    results,
    loading: Boolean(trimmed && asyncState.loading),
  }
}
