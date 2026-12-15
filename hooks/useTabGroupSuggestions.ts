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
import type { TabGroupLearnerState } from '@/utils/page-activity/tab-group-learner'
import {
  dismissGroupSuggestion,
  dismissGroupSuggestions,
  getDismissedGroupSet,
  type ContextPreferences,
} from '@/utils/storage/impl/contextPreferencesStorage'
import {
  recordTabGroupAccept,
  recordTabGroupDismiss,
  restoreTabGroupLearnerState,
} from '@/utils/storage/impl/tabGroupLearnerStorage'

export type UseTabGroupSuggestionsOptions = {
  enabled: boolean
  incognito?: boolean
  windowId?: number
  tabs: chrome.tabs.Tab[]
  snapshot: ActivitySnapshot | null
  preferences: ContextPreferences
  learnerState?: TabGroupLearnerState
  onRefreshTabs?: () => void | Promise<void>
}

export type ApplyTabGroupResult = {
  groupId: number
  groupedTabIds: number[]
  shieldedHost?: string
}

export type UseTabGroupSuggestionsResult = {
  suggestions: TabGroupSuggestion[]
  loading: boolean
  applySuggestion: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<ApplyTabGroupResult>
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
  learnerState,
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
  const undoSnapshotsRef = useRef(new Map<string, TabGroupLearnerState>())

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
      learnerState,
    })
  }, [active, snapshot, windowId, windowTabs, existingGroups, preferences, learnerState])

  const refreshAfterMutation = useCallback(async () => {
    await onRefreshTabs?.()
    setRefreshTick(tick => tick + 1)
  }, [onRefreshTabs])

  const applySuggestion = useCallback(
    async (
      suggestion: TabGroupSuggestion,
      selectedTabIds: number[],
      overrides?: { title?: string; color?: TabGroupColor },
    ): Promise<ApplyTabGroupResult> => {
      const result = await applyTabGroupSuggestion(suggestion, selectedTabIds, overrides)
      let shieldedHost: string | undefined

      if (!incognito) {
        const selectedSet = new Set(selectedTabIds)
        const keptTabs = suggestion.tabs
          .filter(tab => selectedSet.has(tab.tabId))
          .map(tab => ({ canonicalKey: tab.canonicalKey, host: tab.host }))
        const removedTabs = suggestion.tabs
          .filter(tab => !selectedSet.has(tab.tabId))
          .map(tab => ({ canonicalKey: tab.canonicalKey, host: tab.host }))

        const { previous, next } = await recordTabGroupAccept(keptTabs, removedTabs)
        const undoKey = result.groupedTabIds.join(',')
        undoSnapshotsRef.current.set(undoKey, previous)
        if (undoSnapshotsRef.current.size > 20) {
          const oldestKey = undoSnapshotsRef.current.keys().next().value
          if (oldestKey !== undefined) undoSnapshotsRef.current.delete(oldestKey)
        }
        shieldedHost = removedTabs.find(
          tab => (previous.hostRejects[tab.host]?.count ?? 0) < 2 && (next.hostRejects[tab.host]?.count ?? 0) >= 2,
        )?.host
      }

      await refreshAfterMutation()
      return shieldedHost ? { ...result, shieldedHost } : result
    },
    [incognito, refreshAfterMutation],
  )

  const undoGrouping = useCallback(
    async (tabIds: number[]) => {
      await undoTabGroupAction(tabIds)
      if (!incognito) {
        const undoKey = tabIds.join(',')
        const previous = undoSnapshotsRef.current.get(undoKey)
        if (previous) {
          undoSnapshotsRef.current.delete(undoKey)
          await restoreTabGroupLearnerState(previous)
        }
      }
      await refreshAfterMutation()
    },
    [incognito, refreshAfterMutation],
  )

  const dismissSuggestion = useCallback(
    async (fingerprint: string) => {
      const target = suggestions.find(suggestion => suggestion.fingerprint === fingerprint)
      await dismissGroupSuggestion(fingerprint)
      if (!incognito && target) {
        await recordTabGroupDismiss(target.tabs.map(tab => ({ canonicalKey: tab.canonicalKey, host: tab.host })))
      }
    },
    [incognito, suggestions],
  )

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
