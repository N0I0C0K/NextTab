export const DAY_MS = 86_400_000
export const ACTIVITY_WINDOW_MS = 7 * DAY_MS
export const ACTIVITY_RETENTION_MS = 10 * DAY_MS
export const ACTIVITY_BYTE_BUDGET = 2 * 1024 * 1024
export const ACTIVITY_SNAPSHOT_MESSAGE = 'nexttab:page-activity-snapshot'
export const ACTIVITY_SESSION_KEY = 'page-activity-current-view'

export type ActivitySource = 'tab' | 'window' | 'navigation' | 'startup' | 'removed' | 'settings'
export type ActivityReason =
  | 'tab-switch'
  | 'window-blur'
  | 'window-focus'
  | 'window-switch'
  | 'navigation'
  | 'tab-close'
  | 'tab-move'
  | 'tab-replace'
  | 'startup'
  | 'settings-change'
  | 'reconcile'
export type ActivityPage = { id: number; key: string; url: string; title: string }
export type ActivityEvent = {
  id: number
  viewId: string
  pageId: number
  type: 'enter' | 'leave'
  at: number
  source: ActivitySource
  /** Missing on legacy records; their exact cause cannot always be reconstructed from source. */
  reason?: ActivityReason
  tabId?: number
  windowId?: number
  openerTabId?: number
  groupId?: number
}
export type ForegroundPage = {
  tabId: number
  windowId: number
  key: string
  url: string
  title: string
  openerTabId?: number
  groupId?: number
}
export type ActiveView = ForegroundPage & { viewId: string; pageId: number; enteredAt: number }
export type ActivitySnapshot = {
  pages: ActivityPage[]
  events: ActivityEvent[]
  activeViewId: string | null
  now: number
  bytes: number
}

const DROPBOX_SCL_FILE_RE = /^(\/scl\/fi\/[^/]+)\/.*$/
const GITLAB_SUBTAB_RE =
  /^(.*\/-\/(?:merge_requests|issues)\/\d+)(?:\/(?:diffs|pipelines|commits|reports|designs|builds)(?:\/.*)?)?$/
const GITHUB_PR_SUBTAB_RE = /^(\/[^/]+\/[^/]+\/pull\/\d+)(?:\/(?:files|commits|checks)(?:\/.*)?)?$/

/** Extract valid tab relationship metadata while omitting Chrome's -1 ungrouped sentinel. */
export function extractTabContextMeta(tab: chrome.tabs.Tab): { openerTabId?: number; groupId?: number } {
  return {
    ...(typeof tab.openerTabId === 'number' ? { openerTabId: tab.openerTabId } : {}),
    ...(typeof tab.groupId === 'number' && tab.groupId >= 0 ? { groupId: tab.groupId } : {}),
  }
}

/** Statistics group by canonical website, path, and SPA hash route; navigation still uses the full URL. */
export function normalizePageUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    const pathname = url.pathname
      .replace(DROPBOX_SCL_FILE_RE, '$1')
      .replace(GITLAB_SUBTAB_RE, '$1')
      .replace(GITHUB_PR_SUBTAB_RE, '$1')
    let spaHash = ''
    if (url.hash.startsWith('#/') || url.hash.startsWith('#!/')) {
      spaHash = url.hash.split('?')[0]
      const minLength = spaHash.startsWith('#!/') ? 3 : 2
      if (spaHash.length > minLength && spaHash.endsWith('/')) spaHash = spaHash.slice(0, -1)
    }
    return `${url.origin}${pathname}${spaHash}`
  } catch {
    return null
  }
}

export function isReturnablePage(value: string): boolean {
  return normalizePageUrl(value) !== null
}

export function activityDate(time: number): string {
  const date = new Date(time)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
