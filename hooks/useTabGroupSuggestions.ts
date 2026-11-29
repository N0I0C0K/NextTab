import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ActivitySnapshot } from '@/utils/page-activity/model'
import {
  applyTabGroupSuggestion,
  buildTabGroupSuggestions,
  queryWindowTabGroups,
  undoTabGroupAction,
  type TabGroupColor,
  type TabGroupInfo,
  type TabGroupSuggestion,
} from '@/utils/page-activity/tab-groups'
import {
  dismissGroupSuggestion,
  dismissGroupSuggestions,
  getDismissedGroupSet,
  type ContextPreferences,
} from '@/utils/storage/impl/contextPreferencesStorage'

export type UseTabGroupSuggestionsOptions = {
  enabled: boolean
  incognito?: boolean
  windowId?: number
  tabs: chrome.tabs.Tab[]
  snapshot: ActivitySnapshot | null
  preferences: ContextPreferences
  onRefreshTabs?: () => void | Promise<void>
}

export type UseTabGroupSuggestionsResult = {
  suggestions: TabGroupSuggestion[]
  loading: boolean
  applySuggestion: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<{ groupId: number; groupedTabIds: number[] }>
  undoGrouping: (tabIds: number[]) => Promise<void>
  dismissSuggestion: (fingerprint: string) => Promise<void>
  dismissAll: () => Promise<void>
}

/**
 * Compute and manage live smart tab group suggestions for a single normal browser window.
 * Strictly returns an empty list when disabled, in incognito, or missing window/activity context.
 */
export function useTabGroupSuggestions({
  enabled,
  incognito = false,
  windowId,
  tabs,
  snapshot,
  preferences,
  onRefreshTabs,
}: UseTabGroupSuggestionsOptions): UseTabGroupSuggestionsResult {
  const active = enabled && !incognito && windowId !== undefined
  const [groupState, setGroupState] = useState<{
    windowId?: number
    groups: TabGroupInfo[]
    loaded: boolean
  }>({ groups: [], loaded: false })
  const [refreshTick, setRefreshTick] = useState(0)
  const requestIdRef = useRef(0)

  const windowTabs = useMemo(() => {
    if (!active || windowId === undefined) return []
    return tabs.filter(tab => (tab.windowId === undefined || tab.windowId === windowId) && !tab.incognito)
  }, [active, windowId, tabs])

  const windowTabsRef = useRef(windowTabs)
  windowTabsRef.current = windowTabs

  useEffect(() => {
    if (!active || windowId === undefined) {
      requestIdRef.current += 1
      setGroupState({ windowId: undefined, groups: [], loaded: false })
      return
    }

    let cancelled = false
    let debounceTimer: ReturnType<typeof setTimeout> | undefined

    const refresh = async () => {
      const requestId = ++requestIdRef.current
      const groups = await queryWindowTabGroups(windowId, windowTabsRef.current)
      if (!cancelled && requestId === requestIdRef.current) {
        setGroupState({ windowId, groups, loaded: true })
      }
    }

    const schedule = () => {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined
        void refresh()
      }, 60)
    }

    void refresh()
    chrome.tabGroups?.onCreated?.addListener(schedule)
    chrome.tabGroups?.onUpdated?.addListener(schedule)
    chrome.tabGroups?.onRemoved?.addListener(schedule)

    return () => {
      cancelled = true
      if (debounceTimer !== undefined) clearTimeout(debounceTimer)
      chrome.tabGroups?.onCreated?.removeListener(schedule)
      chrome.tabGroups?.onUpdated?.removeListener(schedule)
      chrome.tabGroups?.onRemoved?.removeListener(schedule)
    }
  }, [active, windowId, windowTabs, refreshTick])

  const existingGroups = useMemo(
    () => (active && groupState.windowId === windowId ? groupState.groups : []),
    [active, groupState, windowId],
  )

  const suggestions = useMemo(() => {
    if (!active || !snapshot || windowId === undefined) return []
    const dismissedFingerprints = getDismissedGroupSet(preferences)
    return buildTabGroupSuggestions(snapshot, windowTabs, existingGroups, {
      dismissedFingerprints,
    })
  }, [active, snapshot, windowId, windowTabs, existingGroups, preferences])

  const refreshAfterMutation = useCallback(async () => {
    await onRefreshTabs?.()
    setRefreshTick(tick => tick + 1)
  }, [onRefreshTabs])

  const applySuggestion = useCallback(
    async (
      suggestion: TabGroupSuggestion,
      selectedTabIds: number[],
      overrides?: { title?: string; color?: TabGroupColor },
    ) => {
      const result = await applyTabGroupSuggestion(suggestion, selectedTabIds, overrides)
      await refreshAfterMutation()
      return result
    },
    [refreshAfterMutation],
  )

  const undoGrouping = useCallback(
    async (tabIds: number[]) => {
      await undoTabGroupAction(tabIds)
      await refreshAfterMutation()
    },
    [refreshAfterMutation],
  )

  const dismissSuggestion = useCallback(async (fingerprint: string) => {
    await dismissGroupSuggestion(fingerprint)
  }, [])

  const dismissAll = useCallback(async () => {
    const fingerprints = suggestions.map(suggestion => suggestion.fingerprint)
    if (fingerprints.length === 0) return
    await dismissGroupSuggestions(fingerprints)
  }, [suggestions])

  return {
    suggestions,
    loading: active && !(groupState.windowId === windowId && groupState.loaded),
    applySuggestion,
    undoGrouping,
    dismissSuggestion,
    dismissAll,
  }
}
