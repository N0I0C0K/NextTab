import { ActivityLogStore } from '@/utils/page-activity/store'
import { buildTabGroupSuggestions, queryWindowTabGroups } from '@/utils/page-activity/tab-groups'
import { getDismissedGroupSet, type ContextPreferences } from '@/utils/storage/impl/contextPreferencesStorage'

const SETTINGS_STORAGE_KEY = 'settings-storage'
const CONTEXT_PREFERENCES_KEY = 'context-preferences-storage'
const BADGE_DEBOUNCE_MS = 500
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

  const stored = await chrome.storage.local.get([SETTINGS_STORAGE_KEY, CONTEXT_PREFERENCES_KEY])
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
    const dismissedFingerprints = getDismissedGroupSet(preferences)
    const suggestions = buildTabGroupSuggestions(snapshot, windowTabs, existingGroups, {
      dismissedFingerprints,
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
    if (changes[SETTINGS_STORAGE_KEY] || changes[CONTEXT_PREFERENCES_KEY]) {
      scheduleRefresh()
    }
  })

  chrome.tabGroups?.onUpdated?.addListener(() => scheduleRefresh())
  chrome.tabGroups?.onRemoved?.addListener(() => scheduleRefresh())

  void runRefresh()
}
