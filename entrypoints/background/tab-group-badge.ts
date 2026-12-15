import { ActivityLogStore } from '@/utils/page-activity/store'
import { createEmptyLearnerState, type TabGroupLearnerState } from '@/utils/page-activity/tab-group-learner'
import { buildTabGroupSuggestions, queryWindowTabGroups } from '@/utils/page-activity/tab-groups'
import { getDismissedGroupSet, type ContextPreferences } from '@/utils/storage/impl/contextPreferencesStorage'
import { recordNativeTabGroup } from '@/utils/storage/impl/tabGroupLearnerStorage'

const SETTINGS_STORAGE_KEY = 'settings-storage'
const CONTEXT_PREFERENCES_KEY = 'context-preferences-storage'
const LEARNER_STORAGE_KEY = 'tab-group-learner-storage'
const BADGE_DEBOUNCE_MS = 500
const NATIVE_GROUP_LEARN_DEBOUNCE_MS = 5_000
const BADGE_DOT_TEXT = '•'
const BADGE_DOT_COLOR = '#5b82b8'
const BADGE_TEXT_COLOR = '#ffffff'

export type TabGroupBadgeDeps = {
  store?: Pick<ActivityLogStore, 'snapshot'>
  now?: () => number
  isStale?: () => boolean
}

async function clearBadge(isStale?: () => boolean) {
  if (isStale?.() || !chrome?.action) return
  await chrome.action.setBadgeText({ text: '' })
  if (isStale?.()) return
  const title = chrome.i18n?.getMessage('extensionName') || 'NextTab'
  await chrome.action.setTitle({ title })
}

async function setSuggestionBadge(count: number, isStale?: () => boolean) {
  if (isStale?.() || !chrome?.action) return
  await chrome.action.setBadgeText({ text: BADGE_DOT_TEXT })
  if (isStale?.()) return
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_DOT_COLOR })
  if (isStale?.()) return
  await chrome.action.setBadgeTextColor?.({ color: BADGE_TEXT_COLOR })
  if (isStale?.()) return
  const title = chrome.i18n?.getMessage('tabGroupBadgeTooltip', [String(count)]) || `NextTab (${count})`
  await chrome.action.setTitle({ title })
}

/**
 * Recompute smart tab group suggestions for the currently focused normal window
 * and update the toolbar action badge with a subtle soft-dot indicator.
 */
export async function refreshTabGroupBadge(deps?: TabGroupBadgeDeps): Promise<void> {
  if (chrome?.extension?.inIncognitoContext || !chrome?.action) return

  const now = deps?.now?.() ?? Date.now()
  const isStale = deps?.isStale

  const stored = await chrome.storage.local.get([SETTINGS_STORAGE_KEY, CONTEXT_PREFERENCES_KEY, LEARNER_STORAGE_KEY])
  if (isStale?.()) return

  const settings = stored[SETTINGS_STORAGE_KEY] as
    { showRecentPages?: boolean; showTabGroupSuggestions?: boolean } | undefined
  if (settings?.showRecentPages === false || settings?.showTabGroupSuggestions === false) {
    await clearBadge(isStale)
    return
  }

  const windows = await chrome.windows.getAll({ windowTypes: ['normal', 'popup'] })
  if (isStale?.()) return
  const focused = windows.find(window => window.focused && window.state !== 'minimized')
  if (!focused || focused.incognito || (focused.type !== undefined && focused.type !== 'normal') || !focused.id) {
    await clearBadge(isStale)
    return
  }

  let windowTabs: chrome.tabs.Tab[]
  try {
    windowTabs = (await chrome.tabs.query({ windowId: focused.id })).filter(tab => !tab.incognito)
  } catch {
    await clearBadge(isStale)
    return
  }
  if (isStale?.()) return

  const existingGroups = await queryWindowTabGroups(focused.id, windowTabs)
  if (isStale?.()) return

  const ephemeralStore = deps?.store ? undefined : new ActivityLogStore()
  const store = deps?.store ?? ephemeralStore!
  try {
    const snapshot = await store.snapshot(now, null)
    if (isStale?.()) return

    const preferences = (stored[CONTEXT_PREFERENCES_KEY] as ContextPreferences | undefined) ?? {
      dismissedRelations: [],
    }
    const learnerState = (stored[LEARNER_STORAGE_KEY] as TabGroupLearnerState | undefined) ?? createEmptyLearnerState()
    const dismissedFingerprints = getDismissedGroupSet(preferences)
    const suggestions = buildTabGroupSuggestions(snapshot, windowTabs, existingGroups, {
      dismissedFingerprints,
      learnerState,
      now,
    })

    if (suggestions.length === 0) {
      await clearBadge(isStale)
    } else {
      await setSuggestionBadge(suggestions.length, isStale)
    }
  } finally {
    if (ephemeralStore) {
      await ephemeralStore.close().catch(() => {})
    }
  }
}

/**
 * Start the background listener that debounces toolbar soft-dot badge updates
 * across tab, window, group, and preference changes.
 */
export function startTabGroupBadgeService(deps?: Omit<TabGroupBadgeDeps, 'isStale'>) {
  if (chrome?.extension?.inIncognitoContext) return

  const store = deps?.store ?? new ActivityLogStore()
  let latestRevision = 0
  let debounceTimer: ReturnType<typeof setTimeout> | undefined

  const runRefresh = () => {
    const revision = ++latestRevision
    return refreshTabGroupBadge({
      store,
      now: deps?.now,
      isStale: () => revision !== latestRevision,
    }).catch(error => {
      console.warn('[NextTab:tab-group-badge]', error)
    })
  }

  let nativeLearnTimer: ReturnType<typeof setTimeout> | undefined
  let seenNativeSnapshots = new Set<string>()
  const dirtyGroupIds = new Set<number>()
  let lastExplicitLearnAt = 0

  const learnFromStableNativeGroups = async () => {
    const groupIds = [...dirtyGroupIds]
    dirtyGroupIds.clear()
    if (groupIds.length === 0) return

    const now = deps?.now?.() ?? Date.now()
    if (now - lastExplicitLearnAt < 8_000) return

    const targetIds = new Set(groupIds)
    try {
      const tabs = await chrome.tabs.query({})
      const byGroup = new Map<number, Set<string>>()
      for (const tab of tabs) {
        if (tab.incognito || typeof tab.groupId !== 'number' || !targetIds.has(tab.groupId)) continue
        const rawUrl = tab.url ?? tab.pendingUrl
        if (!rawUrl) continue
        try {
          const parsed = new URL(rawUrl)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
          const hosts = byGroup.get(tab.groupId) ?? new Set<string>()
          hosts.add(parsed.hostname)
          byGroup.set(tab.groupId, hosts)
        } catch {
          // Ignore non-standard tab URLs
        }
      }
      for (const [groupId, hosts] of byGroup) {
        if (hosts.size < 2) continue
        const sortedHosts = [...hosts].sort()
        const key = `${groupId}:${sortedHosts.join('|')}`
        if (seenNativeSnapshots.has(key)) continue
        seenNativeSnapshots.add(key)
        if (seenNativeSnapshots.size > 100) {
          seenNativeSnapshots = new Set([...seenNativeSnapshots].slice(-50))
        }
        await recordNativeTabGroup(sortedHosts, now)
      }
    } catch {
      // Ignore transient tab query errors during window lifecycle changes
    }
  }

  const scheduleNativeLearn = (groupId?: number) => {
    if (typeof groupId !== 'number' || groupId < 0) return
    dirtyGroupIds.add(groupId)
    if (nativeLearnTimer !== undefined) clearTimeout(nativeLearnTimer)
    nativeLearnTimer = setTimeout(() => {
      nativeLearnTimer = undefined
      void learnFromStableNativeGroups()
    }, NATIVE_GROUP_LEARN_DEBOUNCE_MS)
  }

  const scheduleRefresh = () => {
    if (debounceTimer !== undefined) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      void runRefresh()
    }, BADGE_DEBOUNCE_MS)
  }

  chrome.tabs.onCreated.addListener(() => scheduleRefresh())
  chrome.tabs.onRemoved.addListener(() => scheduleRefresh())
  chrome.tabs.onActivated.addListener(() => scheduleRefresh())
  chrome.tabs.onAttached.addListener(() => scheduleRefresh())
  chrome.tabs.onDetached.addListener(() => scheduleRefresh())
  chrome.tabs.onUpdated.addListener((_tabId, changes) => {
    if (typeof changes.groupId === 'number' && changes.groupId >= 0) {
      scheduleNativeLearn(changes.groupId)
    }
    if (
      changes.url !== undefined ||
      changes.groupId !== undefined ||
      changes.pinned !== undefined ||
      changes.status === 'complete'
    ) {
      scheduleRefresh()
    }
  })

  chrome.windows.onFocusChanged.addListener(() => scheduleRefresh())

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes[LEARNER_STORAGE_KEY]) {
      lastExplicitLearnAt = deps?.now?.() ?? Date.now()
      dirtyGroupIds.clear()
    }
    if (changes[SETTINGS_STORAGE_KEY] || changes[CONTEXT_PREFERENCES_KEY] || changes[LEARNER_STORAGE_KEY]) {
      scheduleRefresh()
    }
  })

  chrome.tabGroups?.onUpdated?.addListener(group => {
    scheduleRefresh()
    scheduleNativeLearn(group?.id)
  })
  chrome.tabGroups?.onRemoved?.addListener(() => scheduleRefresh())

  void runRefresh()
}
