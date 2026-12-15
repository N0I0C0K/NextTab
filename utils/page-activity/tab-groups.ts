import { isReturnablePage, normalizePageUrl, type ActivitySnapshot, type ActivitySource } from './model'
import {
  computeLexicalAffinity,
  getHostPairPrior,
  getHostRejectPenalty,
  getThresholdScale,
  isPersonalHub,
  type TabGroupLearnerState,
} from './tab-group-learner'

export type TabGroupColor = 'grey' | 'blue' | 'red' | 'yellow' | 'green' | 'pink' | 'purple' | 'cyan'

export const TAB_GROUP_COLORS: readonly TabGroupColor[] = [
  'blue',
  'purple',
  'green',
  'cyan',
  'yellow',
  'pink',
  'red',
  'grey',
]

export type TabGroupInfo = {
  id: number
  windowId: number
  title: string
  color: TabGroupColor
  tabCount: number
}

export type SuggestedGroupTab = {
  tabId: number
  windowId: number
  url: string
  canonicalKey: string
  title: string
  host: string
  iconUrl?: string
}

export type TabGroupSuggestion =
  | {
      id: string
      kind: 'create'
      fingerprint: string
      windowId: number
      suggestedTitle: string
      suggestedColor: TabGroupColor
      tabs: SuggestedGroupTab[]
      score: number
    }
  | {
      id: string
      kind: 'join'
      fingerprint: string
      windowId: number
      targetGroup: TabGroupInfo
      tabs: SuggestedGroupTab[]
      score: number
    }

export type TabGroupSuggestionOptions = {
  dismissedFingerprints?: ReadonlySet<string>
  learnerState?: TabGroupLearnerState
  maxSuggestions?: number
  now?: number
}

type EligibleTab = SuggestedGroupTab & {
  index: number
  rawTab: chrome.tabs.Tab
}

type BehavioralEdgeReason = 'opener' | 'ping-pong' | 'direct-switch'

type ClusterEdge = {
  u: number
  v: number
  score: number
  reason: BehavioralEdgeReason
}

type ActivitySegment = {
  key: string
  enterAt: number
  leaveAt: number
  dwellMs: number
  source: ActivitySource
}

type PageActivityStats = {
  enters: number
  totalDwellMs: number
  lastVisitTime: number
  latestUrl: string
  latestTitle: string
}

type PairBehavioralStats = {
  forwardCount: number
  backwardCount: number
  pingPongCount: number
  weight: number
}

type BehavioralGraph = {
  allHubKeys: Set<string>
  dwellByKey: Map<string, number>
  getAffinity: (keyA: string, keyB: string) => { score: number; reason: 'ping-pong' | 'direct-switch' } | null
}

const DEFAULT_MAX_SUGGESTIONS = 5
const MAX_CLUSTER_SIZE = 6
const MAX_SUGGESTED_TITLE_LENGTH = 20

const HOUR_MS = 3_600_000
const BEHAVIORAL_HALF_LIFE_HOURS = 36
const DIRECT_GAP_MS = 45_000
const DIRECT_TAU_MS = 15_000
const PING_PONG_WINDOW_MS = 5 * 60_000
const MIN_BEHAVIORAL_AFFINITY = 0.35

const INSTANT_BOUNCE_MIN_ENTERS = 5
const INSTANT_BOUNCE_MAX_AVG_DWELL_MS = 1500
const DYNAMIC_HUB_MIN_NEIGHBORS = 10
const DYNAMIC_HUB_MAX_AVG_DWELL_MS = 30_000
const DYNAMIC_HUB_MAX_TOP2_SHARE = 0.4

const STATIC_HUB_PATH_RE =
  /^\/(?:search|home|paper|my-tasks|ai|trending|explore|notifications|inbox|settings|authorize)\/?$|^\/library(?:\/.*)?$|\/redirect(?:\/|$)|\/(?:signin|sign_in|login|logout|oauth|accountchooser)(?:\/|$)|\/-\/(?:merge_requests|pipelines|issues|jobs)\/?$|\/cycle\/active\/?$|\/issues\/assigned\/?$/i
const ERROR_LOADING_TITLE_RE = /^(?:not found|404(?:\s+not found)?|页面加载出错|error|loading\.\.\.|正在重定向.*)$/i

const LEADING_STATUS_RE = /^[\s💤🌙🔔●•]+/u
const LEADING_UNREAD_RE = /^(?:\(\d+\+?\)|\[\d+\+?\])\s*/
const LEADING_PREFIX_RE = /^(?:\[draft\]|draft:|wip:)\s*/i
const LEADING_DATE_RE = /^(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s*[:\-–|]\s*|\s+|$)|\d{2}\/\d{1,2}:(?:\s*[:\-–|]?\s*))/
const TRAILING_SEPARATOR_RE = /^(.*)\s+(?:[–—|·›]|-)\s+([^–—|·›-]+)$/
const TAIL_SENTENCE_PUNCT_RE = /[。！？!?，,;；]/
const SECONDARY_BREADCRUMB_RE =
  /^(?:合并请求|问题|议题|工单|概览|详情|设置|文档|pull requests?|merge requests?|overview|issues?|discussions?|actions|projects?|settings|boards?|pipelines?|jobs?|commits?|files?)$/i
const ORG_REPO_SLUG_RE = /^[^/\s]+\s*\/\s*[^/\s]+$/
const GENERIC_HOST_TOKENS = new Set(['www', 'com', 'net', 'org', 'app', 'apps', 'gov', 'edu'])

const VALID_COLORS = new Set<string>(TAB_GROUP_COLORS)

function normalizeTabGroupColor(color: string | undefined): TabGroupColor {
  if (color && VALID_COLORS.has(color)) return color as TabGroupColor
  if (color === 'orange') return 'yellow'
  return 'grey'
}

function resolveTabUrl(tab: chrome.tabs.Tab): string {
  return tab.url ?? tab.pendingUrl ?? ''
}

function extractHost(canonicalKey: string): string {
  try {
    return new URL(canonicalKey).hostname
  } catch {
    return ''
  }
}

function recencyDecay(now: number, timestamp: number): number {
  const hoursAgo = Math.max(0, (now - timestamp) / HOUR_MS)
  return 2 ** (-hoursAgo / BEHAVIORAL_HALF_LIFE_HOURS)
}

function isStaticHubPath(canonicalKey: string): boolean {
  try {
    return STATIC_HUB_PATH_RE.test(new URL(canonicalKey).pathname)
  } catch {
    return false
  }
}

function isErrorOrLoadingTitle(title?: string): boolean {
  const trimmed = title?.trim()
  return Boolean(trimmed && ERROR_LOADING_TITLE_RE.test(trimmed))
}

function isBareRootSingleWordHub(rawUrl: string, canonicalKey: string, title?: string): boolean {
  try {
    const canonical = new URL(canonicalKey)
    if (canonical.pathname !== '/' || canonical.hash) return false
    if (rawUrl) {
      const raw = new URL(rawUrl)
      if (raw.pathname !== '/' || raw.hash) return false
    }
    const trimmed = title?.trim()
    if (!trimmed || /^https?:\/\//i.test(trimmed)) return false
    return !/\s/.test(trimmed)
  } catch {
    return false
  }
}

function isStaticHubPage(rawUrl: string, canonicalKey: string, title?: string): boolean {
  return (
    isStaticHubPath(canonicalKey) ||
    isErrorOrLoadingTitle(title) ||
    isBareRootSingleWordHub(rawUrl, canonicalKey, title)
  )
}

function extractHostTokens(fallbackHost?: string): string[] {
  if (!fallbackHost) return []
  const tokens = new Set<string>()
  for (const label of fallbackHost.toLowerCase().split('.')) {
    for (const part of label.split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !GENERIC_HOST_TOKENS.has(part)) tokens.add(part)
    }
    const compact = label.replace(/[^a-z0-9]+/g, '')
    if (compact.length >= 3 && !GENERIC_HOST_TOKENS.has(compact)) tokens.add(compact)
  }
  return [...tokens]
}

function matchesHostToken(tail: string, hostTokens: readonly string[]): boolean {
  if (hostTokens.length === 0) return false
  const lowerTail = tail.toLowerCase()
  const tailParts = lowerTail.split(/[^a-z0-9]+/).filter(Boolean)
  const tailCompact = lowerTail.replace(/[^a-z0-9]+/g, '')
  return hostTokens.some(token => tailParts.includes(token) || tailCompact === token)
}

function capTitleLength(title: string): string {
  const chars = Array.from(title.trim())
  if (chars.length <= MAX_SUGGESTED_TITLE_LENGTH) return chars.join('')
  return `${chars
    .slice(0, MAX_SUGGESTED_TITLE_LENGTH - 1)
    .join('')
    .trimEnd()}…`
}

/**
 * Normalize a page title into a compact Chrome tab group label by stripping status icons,
 * unread counts, draft/WIP prefixes, leading dates, and generic trailing site/breadcrumb suffixes.
 */
export function cleanSuggestedGroupTitle(rawTitle: string, fallbackHost?: string): string {
  let cleaned = rawTitle.trim()
  let previous = ''
  while (cleaned !== previous) {
    previous = cleaned
    cleaned = cleaned
      .replace(LEADING_STATUS_RE, '')
      .replace(LEADING_UNREAD_RE, '')
      .replace(LEADING_PREFIX_RE, '')
      .replace(LEADING_DATE_RE, '')
      .replace(LEADING_STATUS_RE, '')
      .trim()
  }

  const hostTokens = extractHostTokens(fallbackHost)
  const firstMatch = cleaned.match(TRAILING_SEPARATOR_RE)
  if (firstMatch) {
    const head = firstMatch[1].trim()
    const tail = firstMatch[2].trim()
    const shouldStripFirst =
      head.length >= 4 &&
      ((tail.length <= 22 && !TAIL_SENTENCE_PUNCT_RE.test(tail)) || matchesHostToken(tail, hostTokens))
    if (shouldStripFirst) {
      cleaned = head
      const secondMatch = cleaned.match(TRAILING_SEPARATOR_RE)
      if (secondMatch) {
        const nextHead = secondMatch[1].trim()
        const nextTail = secondMatch[2].trim()
        const shouldStripSecond =
          nextHead.length >= 4 &&
          (matchesHostToken(nextTail, hostTokens) ||
            SECONDARY_BREADCRUMB_RE.test(nextTail) ||
            ORG_REPO_SLUG_RE.test(nextTail))
        if (shouldStripSecond) cleaned = nextHead
      }
    }
  }

  if (!cleaned) {
    const fallback = fallbackHost?.trim() || 'New Group'
    return capTitleLength(fallback)
  }
  return capTitleLength(cleaned)
}

function makePairId(a: string, b: string): [string, string, string] {
  const [u, v] = a < b ? [a, b] : [b, a]
  return [u, v, `${u}\0${v}`]
}

function buildBehavioralGraph(snapshot: ActivitySnapshot, now: number): BehavioralGraph {
  const pageById = new Map<number, { key: string; url: string; title: string }>()
  const statsByKey = new Map<string, PageActivityStats>()

  for (const page of snapshot.pages) {
    const canonicalKey = normalizePageUrl(page.url) ?? page.key
    if (!isReturnablePage(canonicalKey)) continue
    pageById.set(page.id, { key: canonicalKey, url: page.url, title: page.title })
    if (!statsByKey.has(canonicalKey)) {
      statsByKey.set(canonicalKey, {
        enters: 0,
        totalDwellMs: 0,
        lastVisitTime: 0,
        latestUrl: page.url,
        latestTitle: page.title,
      })
    }
  }

  const enters = new Map<string, ActivitySnapshot['events'][number]>()
  const leaves = new Map<string, ActivitySnapshot['events'][number]>()
  for (const event of snapshot.events) {
    if (!Number.isFinite(event.at) || event.at > now) continue
    const bucket = event.type === 'enter' ? enters : leaves
    const prev = bucket.get(event.viewId)
    if (!prev || event.at < prev.at) bucket.set(event.viewId, event)
  }

  const segments: ActivitySegment[] = []
  for (const [viewId, enter] of enters) {
    const page = pageById.get(enter.pageId)
    if (!page) continue
    const leave = leaves.get(viewId)
    const leaveAt = leave?.at ?? (viewId === snapshot.activeViewId ? now : undefined)
    if (leaveAt === undefined || (leave && leave.pageId !== enter.pageId) || leaveAt < enter.at) continue
    const dwellMs = leaveAt - enter.at
    segments.push({
      key: page.key,
      enterAt: enter.at,
      leaveAt,
      dwellMs,
      source: enter.source,
    })

    const stats = statsByKey.get(page.key)!
    stats.enters += 1
    stats.totalDwellMs += dwellMs
    if (leaveAt >= stats.lastVisitTime) {
      stats.lastVisitTime = leaveAt
      stats.latestUrl = page.url
      if (page.title.trim()) stats.latestTitle = page.title
    }
  }

  segments.sort((a, b) => a.enterAt - b.enterAt || a.leaveAt - b.leaveAt)

  const staticHubKeys = new Set<string>()
  const dwellByKey = new Map<string, number>()
  for (const [key, stats] of statsByKey) {
    dwellByKey.set(key, stats.totalDwellMs)
    const isBounce =
      stats.enters >= INSTANT_BOUNCE_MIN_ENTERS && stats.totalDwellMs / stats.enters < INSTANT_BOUNCE_MAX_AVG_DWELL_MS
    if (isBounce || isStaticHubPage(stats.latestUrl, key, stats.latestTitle)) {
      staticHubKeys.add(key)
    }
  }

  // First pass: direct neighbor weights among non-static-hubs to detect dynamic hubs.
  const neighborWeights = new Map<string, Map<string, number>>()
  const addNeighborWeight = (from: string, to: string, weight: number) => {
    let map = neighborWeights.get(from)
    if (!map) {
      map = new Map()
      neighborWeights.set(from, map)
    }
    map.set(to, (map.get(to) ?? 0) + weight)
  }

  for (let i = 0; i < segments.length - 1; i++) {
    const prev = segments[i]
    const curr = segments[i + 1]
    if (staticHubKeys.has(prev.key) || staticHubKeys.has(curr.key)) continue
    if (prev.key === curr.key) continue
    const gap = curr.enterAt - prev.leaveAt
    if (gap < 0 || gap > DIRECT_GAP_MS) continue

    const navFactor = prev.source === 'navigation' && curr.source === 'navigation' ? 0.5 : 1.0
    const weight = Math.exp(-gap / DIRECT_TAU_MS) * navFactor * recencyDecay(now, curr.enterAt)
    addNeighborWeight(prev.key, curr.key, weight)
    addNeighborWeight(curr.key, prev.key, weight)
  }

  const allHubKeys = new Set<string>(staticHubKeys)
  for (const [key, neighbors] of neighborWeights) {
    if (neighbors.size < DYNAMIC_HUB_MIN_NEIGHBORS) continue
    const stats = statsByKey.get(key)
    const avgDwellMs = stats && stats.enters > 0 ? stats.totalDwellMs / stats.enters : 0
    if (avgDwellMs >= DYNAMIC_HUB_MAX_AVG_DWELL_MS) continue

    const sortedWeights = [...neighbors.values()].sort((a, b) => b - a)
    const totalWeight = sortedWeights.reduce((sum, value) => sum + value, 0)
    const top2Share = totalWeight > 0 ? ((sortedWeights[0] ?? 0) + (sortedWeights[1] ?? 0)) / totalWeight : 0
    if (top2Share < DYNAMIC_HUB_MAX_TOP2_SHARE) {
      allHubKeys.add(key)
    }
  }

  // Second pass: compute strict bidirectional / ping-pong behavioral affinity excluding all hubs.
  const pairStats = new Map<string, PairBehavioralStats>()
  const weightedDegree = new Map<string, number>()

  const getPair = (u: string, v: string, pairId: string): PairBehavioralStats => {
    let entry = pairStats.get(pairId)
    if (!entry) {
      entry = { forwardCount: 0, backwardCount: 0, pingPongCount: 0, weight: 0 }
      pairStats.set(pairId, entry)
    }
    return entry
  }

  for (let i = 0; i < segments.length - 1; i++) {
    const prev = segments[i]
    const curr = segments[i + 1]
    if (allHubKeys.has(prev.key) || allHubKeys.has(curr.key)) continue
    if (prev.key === curr.key) continue
    const gap = curr.enterAt - prev.leaveAt
    if (gap < 0 || gap > DIRECT_GAP_MS) continue

    const navFactor = prev.source === 'navigation' && curr.source === 'navigation' ? 0.5 : 1.0
    const weight = Math.exp(-gap / DIRECT_TAU_MS) * navFactor * recencyDecay(now, curr.enterAt)
    const [u, , pairId] = makePairId(prev.key, curr.key)
    const entry = getPair(prev.key, curr.key, pairId)
    if (prev.key === u) entry.forwardCount += 1
    else entry.backwardCount += 1
    entry.weight += weight
    weightedDegree.set(prev.key, (weightedDegree.get(prev.key) ?? 0) + weight)
    weightedDegree.set(curr.key, (weightedDegree.get(curr.key) ?? 0) + weight)
  }

  for (let i = 0; i < segments.length - 2; i++) {
    const s0 = segments[i]
    const s1 = segments[i + 1]
    const s2 = segments[i + 2]
    if (allHubKeys.has(s0.key) || allHubKeys.has(s1.key) || allHubKeys.has(s2.key)) continue
    if (s0.key !== s2.key || s0.key === s1.key) continue
    if (s2.enterAt - s0.leaveAt > PING_PONG_WINDOW_MS) continue

    const bonus = 2.5 * recencyDecay(now, s2.enterAt)
    const [, , pairId] = makePairId(s0.key, s1.key)
    const entry = getPair(s0.key, s1.key, pairId)
    entry.pingPongCount += 1
    entry.weight += bonus
    weightedDegree.set(s0.key, (weightedDegree.get(s0.key) ?? 0) + bonus)
    weightedDegree.set(s1.key, (weightedDegree.get(s1.key) ?? 0) + bonus)
  }

  const getAffinity = (keyA: string, keyB: string): { score: number; reason: 'ping-pong' | 'direct-switch' } | null => {
    if (keyA === keyB || allHubKeys.has(keyA) || allHubKeys.has(keyB)) return null
    const [u, v, pairId] = makePairId(keyA, keyB)
    const entry = pairStats.get(pairId)
    if (!entry) return null
    const hasPingPong = entry.pingPongCount >= 1
    const hasBidirectional = entry.forwardCount >= 1 && entry.backwardCount >= 1
    if (!hasPingPong && !hasBidirectional) return null

    const degU = weightedDegree.get(u) ?? 0
    const degV = weightedDegree.get(v) ?? 0
    const denom = Math.sqrt(degU * degV)
    if (denom <= 0) return null
    const affinity = entry.weight / denom
    if (affinity < MIN_BEHAVIORAL_AFFINITY) return null
    return {
      score: affinity,
      reason: hasPingPong ? 'ping-pong' : 'direct-switch',
    }
  }

  return { allHubKeys, dwellByKey, getAffinity }
}

function isTabHub(tab: chrome.tabs.Tab, allHubKeys: ReadonlySet<string>): boolean {
  const rawUrl = resolveTabUrl(tab)
  const canonicalKey = normalizePageUrl(rawUrl)
  if (!canonicalKey) return true
  return allHubKeys.has(canonicalKey) || isStaticHubPage(rawUrl, canonicalKey, tab.title)
}

function pickAnchorTab(clusterTabs: EligibleTab[], dwellByKey: ReadonlyMap<string, number>): EligibleTab {
  let highestDwell = 0
  let dwellAnchor: EligibleTab | undefined
  for (const tab of clusterTabs) {
    const dwell = dwellByKey.get(tab.canonicalKey) ?? 0
    if (dwell > highestDwell) {
      highestDwell = dwell
      dwellAnchor = tab
    }
  }
  if (dwellAnchor) return dwellAnchor

  const clusterIds = new Set(clusterTabs.map(tab => tab.tabId))
  const childCount = new Map<number, number>()
  for (const tab of clusterTabs) {
    const openerId = tab.rawTab.openerTabId
    if (typeof openerId === 'number' && clusterIds.has(openerId) && openerId !== tab.tabId) {
      childCount.set(openerId, (childCount.get(openerId) ?? 0) + 1)
    }
  }

  const openerRoot = clusterTabs.find(
    tab => (childCount.get(tab.tabId) ?? 0) > 0 && !clusterIds.has(tab.rawTab.openerTabId ?? -1),
  )
  if (openerRoot) return openerRoot

  const openerFallback = clusterTabs.find(tab => (childCount.get(tab.tabId) ?? 0) > 0)
  return openerFallback ?? clusterTabs[0]
}

function pickGroupColor(fingerprint: string, usedColors: Set<TabGroupColor>): TabGroupColor {
  const unused = TAB_GROUP_COLORS.find(color => !usedColors.has(color))
  if (unused) {
    usedColors.add(unused)
    return unused
  }
  let hash = 0
  for (let i = 0; i < fingerprint.length; i++) {
    hash = (hash * 31 + fingerprint.charCodeAt(i)) >>> 0
  }
  return TAB_GROUP_COLORS[hash % TAB_GROUP_COLORS.length]
}

function toSuggestedTab(tab: EligibleTab): SuggestedGroupTab {
  return {
    tabId: tab.tabId,
    windowId: tab.windowId,
    url: tab.url,
    canonicalKey: tab.canonicalKey,
    title: tab.title,
    host: tab.host,
    ...(tab.iconUrl ? { iconUrl: tab.iconUrl } : {}),
  }
}

type TabMatchTarget = {
  canonicalKey: string
  host: string
  title: string
  url: string
}

function getAdjustedPairAffinity(
  a: TabMatchTarget,
  b: TabMatchTarget,
  graph: BehavioralGraph,
  learner: TabGroupLearnerState | undefined,
  now: number,
): { score: number; reason: 'ping-pong' | 'direct-switch' } | null {
  const base = graph.getAffinity(a.canonicalKey, b.canonicalKey)
  if (!learner) return base

  const prior = getHostPairPrior(learner, a.host, b.host, now)
  const hostPen = Math.max(getHostRejectPenalty(learner, a.host), getHostRejectPenalty(learner, b.host))
  const lex = computeLexicalAffinity(a, b)
  const effLex = a.host !== b.host || lex.hasSharedId || base !== null ? lex.score : 0

  if (base) {
    const adjusted = Math.max(0, base.score + effLex * 0.6 + prior * 0.45 - hostPen)
    return adjusted > 0 ? { score: adjusted, reason: base.reason } : null
  }

  // Allow strong 0-MB lexical match (optionally backed by positive cross-host prior) to form an edge
  if ((effLex >= 0.35 && prior >= -0.05) || (effLex >= 0.25 && prior >= 0.08)) {
    const score = Math.max(0, effLex + prior * 0.5 - hostPen)
    if (score > 0) return { score, reason: 'direct-switch' }
  }
  return null
}

/**
 * Compute single-window smart tab group suggestions:
 * Step A matches ungrouped non-hub tabs to existing groups (join), and Step B grows dense core
 * clusters from remaining ungrouped non-hub tabs into candidate new groups (create).
 */
export function buildTabGroupSuggestions(
  snapshot: ActivitySnapshot,
  windowTabs: chrome.tabs.Tab[],
  existingGroups: TabGroupInfo[],
  options?: TabGroupSuggestionOptions,
): TabGroupSuggestion[] {
  const maxSuggestions = options?.maxSuggestions ?? DEFAULT_MAX_SUGGESTIONS
  if (maxSuggestions <= 0 || windowTabs.length === 0) return []

  const now = options?.now ?? snapshot.now ?? Date.now()
  const dismissed = options?.dismissedFingerprints
  const learner = options?.learnerState
  const minBehavioralAffinity = MIN_BEHAVIORAL_AFFINITY * getThresholdScale(learner)
  const windowId = windowTabs.find(t => typeof t.windowId === 'number')?.windowId ?? existingGroups[0]?.windowId
  if (windowId === undefined) return []

  const expectedIncognito = Boolean(windowTabs[0].incognito)
  const scopedTabs = windowTabs.filter(
    t => (t.windowId === undefined || t.windowId === windowId) && Boolean(t.incognito) === expectedIncognito,
  )
  if (scopedTabs.length === 0) return []

  const graph = buildBehavioralGraph(snapshot, now)
  const groupedTabsByGroupId = new Map<number, chrome.tabs.Tab[]>()
  const ungroupedTabs: EligibleTab[] = []

  for (let i = 0; i < scopedTabs.length; i++) {
    const tab = scopedTabs[i]
    if (typeof tab.id !== 'number') continue
    if (typeof tab.groupId === 'number' && tab.groupId >= 0) {
      const list = groupedTabsByGroupId.get(tab.groupId)
      if (list) list.push(tab)
      else groupedTabsByGroupId.set(tab.groupId, [tab])
      continue
    }
    if (tab.pinned) continue
    const rawUrl = resolveTabUrl(tab)
    const canonicalKey = normalizePageUrl(rawUrl)
    if (!canonicalKey || isTabHub(tab, graph.allHubKeys) || isPersonalHub(learner, canonicalKey)) continue
    const host = extractHost(canonicalKey)
    ungroupedTabs.push({
      tabId: tab.id,
      windowId: tab.windowId ?? windowId,
      url: rawUrl,
      canonicalKey,
      title: tab.title?.trim() || host || rawUrl,
      host,
      ...(tab.favIconUrl ? { iconUrl: tab.favIconUrl } : {}),
      index: tab.index ?? i,
      rawTab: tab,
    })
  }

  ungroupedTabs.sort((a, b) => a.index - b.index || a.tabId - b.tabId)
  if (ungroupedTabs.length === 0) return []

  // Step A: Match ungrouped non-hub tabs to existing groups in this window.
  const activeGroups = existingGroups
    .filter(group => group.windowId === windowId && (groupedTabsByGroupId.get(group.id)?.length ?? 0) >= 1)
    .map(group => {
      const members = groupedTabsByGroupId.get(group.id)!
      const allCanonicalKeys = new Set<string>()
      const nonHubMembers: chrome.tabs.Tab[] = []
      const nonHubTabIds = new Set<number>()
      const nonHubTargets: TabMatchTarget[] = []
      for (const member of members) {
        const url = resolveTabUrl(member)
        const key = normalizePageUrl(url)
        if (key) allCanonicalKeys.add(key)
        if (!isTabHub(member, graph.allHubKeys) && (!key || !isPersonalHub(learner, key))) {
          nonHubMembers.push(member)
          if (typeof member.id === 'number') nonHubTabIds.add(member.id)
          if (key) {
            const host = extractHost(key)
            nonHubTargets.push({
              canonicalKey: key,
              host,
              title: member.title?.trim() || host || url,
              url,
            })
          }
        }
      }
      return { group, allCanonicalKeys, nonHubMembers, nonHubTabIds, nonHubTargets }
    })

  const joinMatches = new Map<number, { group: TabGroupInfo; tabs: EligibleTab[]; score: number }>()
  const assignedTabIds = new Set<number>()

  if (activeGroups.length > 0) {
    for (const orphan of ungroupedTabs) {
      let bestTarget: (typeof activeGroups)[number] | undefined
      let bestScore = 0

      for (const candidate of activeGroups) {
        const hasOpenerLink =
          (typeof orphan.rawTab.openerTabId === 'number' && candidate.nonHubTabIds.has(orphan.rawTab.openerTabId)) ||
          candidate.nonHubMembers.some(member => member.openerTabId === orphan.tabId)
        const hasCanonicalLink = candidate.allCanonicalKeys.has(orphan.canonicalKey)
        const structuralScore = (hasOpenerLink ? 3.0 : 0) + (hasCanonicalLink ? 3.5 : 0)

        let bestBehavioral = 0
        let behavioralSum = 0
        for (const memberTarget of candidate.nonHubTargets) {
          const affinity = getAdjustedPairAffinity(orphan, memberTarget, graph, learner, now)
          if (!affinity) continue
          behavioralSum += affinity.score
          if (affinity.score > bestBehavioral) bestBehavioral = affinity.score
        }

        const qualifies = hasOpenerLink || hasCanonicalLink || bestBehavioral >= minBehavioralAffinity
        if (!qualifies) continue

        const totalScore = structuralScore + behavioralSum
        if (
          totalScore > bestScore ||
          (totalScore === bestScore &&
            bestTarget &&
            (candidate.group.tabCount > bestTarget.group.tabCount ||
              (candidate.group.tabCount === bestTarget.group.tabCount && candidate.group.id < bestTarget.group.id)))
        ) {
          bestScore = totalScore
          bestTarget = candidate
        }
      }

      if (bestTarget && bestScore > 0) {
        assignedTabIds.add(orphan.tabId)
        const bucket = joinMatches.get(bestTarget.group.id)
        if (bucket) {
          bucket.tabs.push(orphan)
          bucket.score += bestScore
        } else {
          joinMatches.set(bestTarget.group.id, { group: bestTarget.group, tabs: [orphan], score: bestScore })
        }
      }
    }
  }

  const suggestions: TabGroupSuggestion[] = []
  for (const entry of joinMatches.values()) {
    const sortedTabs = [...entry.tabs].sort((a, b) => a.index - b.index || a.tabId - b.tabId)
    const sortedKeys = [...new Set(sortedTabs.map(t => t.canonicalKey))].sort()
    const fingerprint = `join:${entry.group.id}:${sortedKeys.join('|')}`
    if (dismissed?.has(fingerprint)) continue
    suggestions.push({
      id: fingerprint,
      kind: 'join',
      fingerprint,
      windowId,
      targetGroup: entry.group,
      tabs: sortedTabs.map(toSuggestedTab),
      score: entry.score,
    })
  }

  // Step B: Dense core growth from strongest edges (no BFS chaining).
  const remaining = ungroupedTabs.filter(tab => !assignedTabIds.has(tab.tabId))
  const createCandidates: Array<{
    fingerprint: string
    suggestedTitle: string
    tabs: SuggestedGroupTab[]
    score: number
  }> = []

  if (remaining.length >= 2) {
    const remainingById = new Map(remaining.map(t => [t.tabId, t]))
    const edges: ClusterEdge[] = []
    const edgeScoreByPair = new Map<string, number>()

    for (let i = 0; i < remaining.length; i++) {
      const a = remaining[i]
      for (let j = i + 1; j < remaining.length; j++) {
        const b = remaining[j]
        if (a.canonicalKey === b.canonicalKey) continue

        const hasOpener = a.rawTab.openerTabId === b.tabId || b.rawTab.openerTabId === a.tabId
        const affinity = getAdjustedPairAffinity(a, b, graph, learner, now)
        if (!hasOpener && (!affinity || affinity.score < minBehavioralAffinity)) continue

        const score = (hasOpener ? 3.0 : 0) + (affinity ? affinity.score : 0)
        const reason: BehavioralEdgeReason = hasOpener ? 'opener' : affinity!.reason
        const [u, v] = a.tabId < b.tabId ? [a.tabId, b.tabId] : [b.tabId, a.tabId]
        edges.push({ u, v, score, reason })
        edgeScoreByPair.set(`${u}:${v}`, score)
      }
    }

    edges.sort((e1, e2) => {
      if (e2.score !== e1.score) return e2.score - e1.score
      const t1u = remainingById.get(e1.u)!
      const t1v = remainingById.get(e1.v)!
      const t2u = remainingById.get(e2.u)!
      const t2v = remainingById.get(e2.v)!
      const minIdx1 = Math.min(t1u.index, t1v.index)
      const minIdx2 = Math.min(t2u.index, t2v.index)
      if (minIdx1 !== minIdx2) return minIdx1 - minIdx2
      const maxIdx1 = Math.max(t1u.index, t1v.index)
      const maxIdx2 = Math.max(t2u.index, t2v.index)
      if (maxIdx1 !== maxIdx2) return maxIdx1 - maxIdx2
      return e1.u - e2.u || e1.v - e2.v
    })

    const clusteredTabIds = new Set<number>()

    for (const seed of edges) {
      if (clusteredTabIds.has(seed.u) || clusteredTabIds.has(seed.v)) continue

      const seedU = remainingById.get(seed.u)!
      const seedV = remainingById.get(seed.v)!
      const cluster: EligibleTab[] = [seedU, seedV]
      const clusterTabIds = new Set<number>([seedU.tabId, seedV.tabId])
      const clusterKeys = new Set<string>([seedU.canonicalKey, seedV.canonicalKey])

      while (cluster.length < MAX_CLUSTER_SIZE) {
        let bestCandidate: EligibleTab | undefined
        let bestCandidateScore = -1

        for (const candidate of remaining) {
          if (clusteredTabIds.has(candidate.tabId) || clusterTabIds.has(candidate.tabId)) continue
          if (clusterKeys.has(candidate.canonicalKey)) continue

          let openerLinkCount = 0
          let strongBehavCount = 0
          let behavSum = 0

          for (const member of cluster) {
            if (candidate.rawTab.openerTabId === member.tabId || member.rawTab.openerTabId === candidate.tabId) {
              openerLinkCount += 1
            }
            const affinity = getAdjustedPairAffinity(candidate, member, graph, learner, now)
            if (affinity) {
              strongBehavCount += 1
              behavSum += affinity.score
            }
          }

          const requiredNeighbors = Math.ceil(cluster.length * 0.5)
          const avgBehav = behavSum / cluster.length
          const qualifiesByOpener = openerLinkCount > 0
          const qualifiesByBehavior = strongBehavCount >= requiredNeighbors && avgBehav >= minBehavioralAffinity
          if (!qualifiesByOpener && !qualifiesByBehavior) continue

          const candidateScore = openerLinkCount * 3.0 + behavSum
          if (
            candidateScore > bestCandidateScore ||
            (candidateScore === bestCandidateScore &&
              bestCandidate &&
              (candidate.index < bestCandidate.index ||
                (candidate.index === bestCandidate.index && candidate.tabId < bestCandidate.tabId)))
          ) {
            bestCandidateScore = candidateScore
            bestCandidate = candidate
          }
        }

        if (!bestCandidate) break
        cluster.push(bestCandidate)
        clusterTabIds.add(bestCandidate.tabId)
        clusterKeys.add(bestCandidate.canonicalKey)
      }

      const distinctHosts = new Set(cluster.map(t => t.host).filter(Boolean)).size
      const passesQualityGate = cluster.length >= 3 || (cluster.length >= 2 && distinctHosts >= 2)
      if (!passesQualityGate) continue

      for (const member of cluster) clusteredTabIds.add(member.tabId)

      const sortedClusterTabs = [...cluster].sort((a, b) => a.index - b.index || a.tabId - b.tabId)
      const uniqueKeys = [...clusterKeys].sort()
      const fingerprint = `create:${uniqueKeys.join('|')}`
      if (dismissed?.has(fingerprint)) continue

      let score = 0
      for (let i = 0; i < sortedClusterTabs.length; i++) {
        for (let j = i + 1; j < sortedClusterTabs.length; j++) {
          const idA = sortedClusterTabs[i].tabId
          const idB = sortedClusterTabs[j].tabId
          const key = idA < idB ? `${idA}:${idB}` : `${idB}:${idA}`
          score += edgeScoreByPair.get(key) ?? 0
        }
      }

      const anchor = pickAnchorTab(sortedClusterTabs, graph.dwellByKey)
      const suggestedTitle = cleanSuggestedGroupTitle(anchor.title, anchor.host)

      createCandidates.push({
        fingerprint,
        suggestedTitle,
        tabs: sortedClusterTabs.map(toSuggestedTab),
        score,
      })
    }
  }

  // Combine, sort, and slice first, then assign deterministic colors to surviving create suggestions.
  const combined: Array<
    { kind: 'join'; suggestion: TabGroupSuggestion } | { kind: 'create'; candidate: (typeof createCandidates)[number] }
  > = [
    ...suggestions.map(suggestion => ({ kind: 'join' as const, suggestion })),
    ...createCandidates.map(candidate => ({ kind: 'create' as const, candidate })),
  ]

  combined.sort((a, b) => {
    const aScore = a.kind === 'join' ? a.suggestion.score : a.candidate.score
    const bScore = b.kind === 'join' ? b.suggestion.score : b.candidate.score
    if (bScore !== aScore) return bScore - aScore
    const aLen = a.kind === 'join' ? a.suggestion.tabs.length : a.candidate.tabs.length
    const bLen = b.kind === 'join' ? b.suggestion.tabs.length : b.candidate.tabs.length
    if (bLen !== aLen) return bLen - aLen
    const aFp = a.kind === 'join' ? a.suggestion.fingerprint : a.candidate.fingerprint
    const bFp = b.kind === 'join' ? b.suggestion.fingerprint : b.candidate.fingerprint
    return aFp.localeCompare(bFp)
  })

  const usedColors = new Set<TabGroupColor>(
    existingGroups.filter(g => g.windowId === windowId).map(g => normalizeTabGroupColor(g.color)),
  )

  return combined.slice(0, maxSuggestions).map(entry => {
    if (entry.kind === 'join') return entry.suggestion
    const { fingerprint, suggestedTitle, tabs, score } = entry.candidate
    return {
      id: fingerprint,
      kind: 'create',
      fingerprint,
      windowId,
      suggestedTitle,
      suggestedColor: pickGroupColor(fingerprint, usedColors),
      tabs,
      score,
    }
  })
}

/** Query Chrome tab groups in a window and attach live tab counts; returns [] when unsupported. */
export async function queryWindowTabGroups(windowId: number, tabs: chrome.tabs.Tab[]): Promise<TabGroupInfo[]> {
  if (typeof chrome?.tabGroups?.query !== 'function') return []
  try {
    const groups = await chrome.tabGroups.query({ windowId })
    const counts = new Map<number, number>()
    for (const tab of tabs) {
      if (
        (tab.windowId === undefined || tab.windowId === windowId) &&
        typeof tab.groupId === 'number' &&
        tab.groupId >= 0
      ) {
        counts.set(tab.groupId, (counts.get(tab.groupId) ?? 0) + 1)
      }
    }
    return groups.map(group => ({
      id: group.id,
      windowId: group.windowId,
      title: group.title ?? '',
      color: normalizeTabGroupColor(group.color),
      tabCount: counts.get(group.id) ?? 0,
    }))
  } catch {
    return []
  }
}

async function fetchTabsForValidation(tabIds: number[], windowId: number): Promise<Map<number, chrome.tabs.Tab>> {
  const result = new Map<number, chrome.tabs.Tab>()
  if (typeof chrome?.tabs?.get === 'function') {
    const resolved = await Promise.all(tabIds.map(id => chrome.tabs.get(id).catch(() => null)))
    for (const tab of resolved) {
      if (tab && typeof tab.id === 'number') result.set(tab.id, tab)
    }
    return result
  }
  if (typeof chrome?.tabs?.query === 'function') {
    const windowTabs = await chrome.tabs.query({ windowId }).catch(() => [] as chrome.tabs.Tab[])
    for (const tab of windowTabs) {
      if (typeof tab.id === 'number') result.set(tab.id, tab)
    }
  }
  return result
}

/**
 * Revalidate selected tabs against live browser state and either create a new native tab group
 * or join an existing group.
 */
export async function applyTabGroupSuggestion(
  suggestion: TabGroupSuggestion,
  selectedTabIds: number[],
  overrides?: { title?: string; color?: TabGroupColor },
): Promise<{ groupId: number; groupedTabIds: number[] }> {
  if (typeof chrome?.tabs?.group !== 'function') {
    throw new Error('Tab groups API is unavailable')
  }

  const uniqueIds = [...new Set(selectedTabIds)]
  const liveTabs = await fetchTabsForValidation(uniqueIds, suggestion.windowId)
  const validTabIds = uniqueIds.filter(id => {
    const tab = liveTabs.get(id)
    return (
      tab !== undefined &&
      tab.windowId === suggestion.windowId &&
      !tab.pinned &&
      (tab.groupId === undefined || tab.groupId < 0)
    )
  })

  if (suggestion.kind === 'create') {
    if (validTabIds.length < 2) {
      throw new Error('At least 2 ungrouped tabs in the target window are required to create a group')
    }
    const groupId = await chrome.tabs.group({
      tabIds: validTabIds,
      createProperties: { windowId: suggestion.windowId },
    })
    const title = overrides?.title?.trim() || suggestion.suggestedTitle
    const color = overrides?.color ?? suggestion.suggestedColor
    if (typeof chrome?.tabGroups?.update === 'function') {
      await chrome.tabGroups.update(groupId, { title, color })
    }
    return { groupId, groupedTabIds: validTabIds }
  }

  if (validTabIds.length < 1) {
    throw new Error('At least 1 ungrouped tab in the target window is required to join a group')
  }

  if (typeof chrome?.tabGroups?.get === 'function') {
    try {
      const target = await chrome.tabGroups.get(suggestion.targetGroup.id)
      if (!target || target.windowId !== suggestion.windowId) {
        throw new Error('Target tab group is no longer in this window')
      }
    } catch {
      throw new Error('Target tab group no longer exists')
    }
  } else if (typeof chrome?.tabs?.query === 'function') {
    const windowTabs = await chrome.tabs.query({ windowId: suggestion.windowId })
    if (!windowTabs.some(tab => tab.groupId === suggestion.targetGroup.id)) {
      throw new Error('Target tab group no longer exists')
    }
  }

  const groupId = await chrome.tabs.group({
    tabIds: validTabIds,
    groupId: suggestion.targetGroup.id,
  })
  return { groupId: groupId ?? suggestion.targetGroup.id, groupedTabIds: validTabIds }
}

/** Undo a grouping action by ungrouping any specified tabs that still exist and are grouped. */
export async function undoTabGroupAction(tabIds: number[]): Promise<void> {
  if (typeof chrome?.tabs?.ungroup !== 'function') return
  const uniqueIds = [...new Set(tabIds)]
  if (uniqueIds.length === 0) return

  let validIds: number[] = []
  if (typeof chrome?.tabs?.get === 'function') {
    const resolved = await Promise.all(uniqueIds.map(id => chrome.tabs.get(id).catch(() => null)))
    validIds = resolved
      .filter((tab): tab is chrome.tabs.Tab => Boolean(tab && typeof tab.id === 'number' && (tab.groupId ?? -1) >= 0))
      .map(tab => tab.id!)
  } else if (typeof chrome?.tabs?.query === 'function') {
    const allTabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[])
    const groupedSet = new Set(
      allTabs.filter(tab => typeof tab.id === 'number' && (tab.groupId ?? -1) >= 0).map(tab => tab.id!),
    )
    validIds = uniqueIds.filter(id => groupedSet.has(id))
  }

  if (validIds.length > 0) {
    await chrome.tabs.ungroup(validIds)
  }
}
