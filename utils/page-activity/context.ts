import {
  isReturnablePage,
  normalizePageUrl,
  type ActivityReason,
  type ActivitySnapshot,
  type ActivitySource,
} from './model'

const HOUR_MS = 3_600_000
const HALF_LIFE_HOURS = 72
const DIRECT_GAP_MS = 60_000
const DIRECT_TAU_MS = 15_000
const EPISODE_GAP_MS = 5 * 60_000
const PING_PONG_WINDOW_MS = 5 * 60_000
const CO_OCCURRENCE_CAP_MS = 120_000
const MIN_CONFIDENCE_SCORE = 0.05
const DEFAULT_LIMIT = 20
const REDIRECT_PATH_RE = /\/redirect(?:\/|$)/i

export type ActivitySegment = {
  key: string
  url: string
  title: string
  enterAt: number
  leaveAt: number
  dwellMs: number
  source: ActivitySource
  reason?: ActivityReason
  tabId?: number
  windowId?: number
  openerTabId?: number
  groupId?: number
}

export type ContextAnchor = {
  url?: string
  tabId?: number
  groupId?: number
  openerTabId?: number
}

export type RelatedPageReason = 'opener' | 'group' | 'ping-pong' | 'direct-switch' | 'co-occurrence'

export type ContextPageResult = {
  canonicalKey: string
  url: string
  title: string
  isOpen: boolean
  tabId?: number
  windowId?: number
  iconUrl?: string
  lastVisitTime?: number
  score: number
  reason: RelatedPageReason
}

export type RecentSwitchPage = {
  canonicalKey: string
  url: string
  title: string
  isOpen: boolean
  tabId?: number
  windowId?: number
  iconUrl?: string
  lastVisitTime: number
  dwellMs?: number
}

export type TaskClusterPage = {
  canonicalKey: string
  url: string
  title: string
  isOpen: boolean
  tabId?: number
  windowId?: number
  iconUrl?: string
  lastVisitTime: number
  dwellMs: number
}

export type TaskCluster = {
  id: string
  pages: TaskClusterPage[]
  openCount: number
  closedCount: number
  totalDwellMs: number
  domainCount: number
  domains: string[]
  lastActiveAt: number
}

export type ContextQueryOptions = {
  limit?: number
  dismissedKeys?: ReadonlySet<string>
  now?: number
}

export type ClusterDiscoveryOptions = {
  now?: number
  minSize?: number
  dismissedKeys?: ReadonlySet<string>
}

type CanonicalPageMeta = {
  key: string
  url: string
  title: string
  lastVisitTime: number
  totalDwellMs: number
  enters: number
  hostname: string
  isRedirectPath: boolean
  isSearchHub: boolean
}

type PreparedSnapshot = {
  now: number
  segments: ActivitySegment[]
  pageById: Map<number, { key: string; url: string; title: string }>
  metaByKey: Map<string, CanonicalPageMeta>
  suppressedKeys: Set<string>
  searchHubKeys: Set<string>
  nonBridgingKeys: Set<string>
}

type AnchorStats = {
  directWeight: number
  pingPongWeight: number
  coOccurrenceWeight: number
  directTransitions: number
  episodeCount: number
}

type Episode = {
  endAt: number
  nodes: Map<string, number>
}

function recencyDecay(now: number, timestamp: number): number {
  const hoursAgo = Math.max(0, (now - timestamp) / HOUR_MS)
  return 2 ** (-hoursAgo / HALF_LIFE_HOURS)
}

function fallbackTitle(canonicalKey: string): string {
  try {
    const parsed = new URL(canonicalKey)
    return `${parsed.hostname}${parsed.pathname}`
  } catch {
    return canonicalKey
  }
}

function resolveTabUrl(tab: chrome.tabs.Tab): string {
  return tab.url ?? tab.pendingUrl ?? ''
}

function analyzeCanonicalKey(key: string): { hostname: string; isRedirectPath: boolean; isSearchHub: boolean } {
  try {
    const parsed = new URL(key)
    const pathname = parsed.pathname
    return {
      hostname: parsed.hostname,
      isRedirectPath: REDIRECT_PATH_RE.test(pathname),
      isSearchHub: pathname === '/search' || pathname === '/search/',
    }
  } catch {
    return { hostname: '', isRedirectPath: false, isSearchHub: false }
  }
}

function prepareSnapshot(snapshot: ActivitySnapshot, explicitNow?: number): PreparedSnapshot {
  const now = explicitNow ?? snapshot.now
  const pageById = new Map<number, { key: string; url: string; title: string }>()
  const metaByKey = new Map<string, CanonicalPageMeta>()
  const analysisCache = new Map<string, ReturnType<typeof analyzeCanonicalKey>>()

  const getAnalysis = (key: string) => {
    let cached = analysisCache.get(key)
    if (!cached) {
      cached = analyzeCanonicalKey(key)
      analysisCache.set(key, cached)
    }
    return cached
  }

  for (const page of snapshot.pages) {
    const canonicalKey = normalizePageUrl(page.url) ?? page.key
    if (!isReturnablePage(canonicalKey)) continue
    pageById.set(page.id, { key: canonicalKey, url: page.url, title: page.title })
    if (!metaByKey.has(canonicalKey)) {
      const analysis = getAnalysis(canonicalKey)
      metaByKey.set(canonicalKey, {
        key: canonicalKey,
        url: page.url,
        title: page.title,
        lastVisitTime: 0,
        totalDwellMs: 0,
        enters: 0,
        hostname: analysis.hostname,
        isRedirectPath: analysis.isRedirectPath,
        isSearchHub: analysis.isSearchHub,
      })
    }
  }

  const enters = new Map<string, ActivitySnapshot['events'][number]>()
  const leaves = new Map<string, ActivitySnapshot['events'][number]>()
  for (const event of snapshot.events) {
    if (!Number.isFinite(event.at) || event.at > now) continue
    const records = event.type === 'enter' ? enters : leaves
    const previous = records.get(event.viewId)
    if (!previous || event.at < previous.at) records.set(event.viewId, event)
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
      url: page.url,
      title: page.title,
      enterAt: enter.at,
      leaveAt,
      dwellMs,
      source: enter.source,
      reason: enter.reason,
      tabId: enter.tabId ?? leave?.tabId,
      windowId: enter.windowId ?? leave?.windowId,
      openerTabId: enter.openerTabId,
      groupId: enter.groupId,
    })

    const meta = metaByKey.get(page.key)!
    meta.enters += 1
    meta.totalDwellMs += dwellMs
    if (leaveAt >= meta.lastVisitTime) {
      meta.lastVisitTime = leaveAt
      meta.url = page.url
      if (page.title.trim()) meta.title = page.title
    }
  }

  segments.sort((a, b) => a.enterAt - b.enterAt || a.leaveAt - b.leaveAt)

  const suppressedKeys = new Set<string>()
  const searchHubKeys = new Set<string>()
  const nonBridgingKeys = new Set<string>()

  for (const [key, meta] of metaByKey) {
    const isBounce = meta.enters >= 5 && meta.totalDwellMs / meta.enters < 1500
    if (meta.isRedirectPath || isBounce) {
      suppressedKeys.add(key)
      nonBridgingKeys.add(key)
    }
    if (meta.isSearchHub) {
      searchHubKeys.add(key)
      nonBridgingKeys.add(key)
    }
  }

  return { now, segments, pageById, metaByKey, suppressedKeys, searchHubKeys, nonBridgingKeys }
}

function indexOpenTabsByKey(
  openTabs: chrome.tabs.Tab[],
  excludeTabId?: number,
  expectedIncognito?: boolean,
): Map<string, chrome.tabs.Tab[]> {
  const byKey = new Map<string, chrome.tabs.Tab[]>()
  for (const tab of openTabs) {
    if (excludeTabId !== undefined && tab.id === excludeTabId) continue
    if (expectedIncognito !== undefined && Boolean(tab.incognito) !== expectedIncognito) continue
    const rawUrl = resolveTabUrl(tab)
    const key = normalizePageUrl(rawUrl)
    if (!key) continue
    const list = byKey.get(key)
    if (list) list.push(tab)
    else byKey.set(key, [tab])
  }
  return byKey
}

function buildEpisodes(
  segments: ActivitySegment[],
  nodeOf: (seg: ActivitySegment) => string,
  nonBridgingKeys: ReadonlySet<string>,
  searchHubKeys: ReadonlySet<string>,
): Episode[] {
  const episodes: Episode[] = []
  let current: Episode | null = null

  for (const seg of segments) {
    // Generic /search hubs split episodes so unrelated tasks searched consecutively do not co-occur.
    if (searchHubKeys.has(seg.key)) {
      if (current && current.nodes.size > 0) episodes.push(current)
      current = null
      continue
    }
    if (nonBridgingKeys.has(seg.key)) continue

    const node = nodeOf(seg)
    if (!current || seg.enterAt - current.endAt > EPISODE_GAP_MS) {
      if (current && current.nodes.size > 0) episodes.push(current)
      current = { endAt: seg.leaveAt, nodes: new Map([[node, seg.dwellMs]]) }
    } else {
      current.endAt = Math.max(current.endAt, seg.leaveAt)
      current.nodes.set(node, (current.nodes.get(node) ?? 0) + seg.dwellMs)
    }
  }
  if (current && current.nodes.size > 0) episodes.push(current)
  return episodes
}

function accumulateEpisodeDegrees(
  episodes: Episode[],
  now: number,
  weightedDegree: Map<string, number>,
  episodeFreq: Map<string, number>,
) {
  for (const episode of episodes) {
    for (const node of episode.nodes.keys()) {
      episodeFreq.set(node, (episodeFreq.get(node) ?? 0) + 1)
    }
    const size = episode.nodes.size
    if (size < 2) continue

    const decay = recencyDecay(now, episode.endAt)
    const denom = Math.max(1, size - 1)
    const sqrtDwells: Array<[string, number]> = []
    let sumSqrt = 0
    for (const [node, dwellMs] of episode.nodes) {
      const sq = Math.sqrt(Math.min(dwellMs, CO_OCCURRENCE_CAP_MS) / CO_OCCURRENCE_CAP_MS)
      sqrtDwells.push([node, sq])
      sumSqrt += sq
    }
    for (const [node, sq] of sqrtDwells) {
      const degDelta = ((sq * (sumSqrt - sq)) / denom) * decay
      weightedDegree.set(node, (weightedDegree.get(node) ?? 0) + degDelta)
    }
  }
}

function pickBestLiveTab(
  tabs: chrome.tabs.Tab[],
  anchorTabId?: number,
  anchorGroupId?: number,
  anchorOpenerTabId?: number,
): chrome.tabs.Tab {
  if (tabs.length === 1) return tabs[0]
  return [...tabs].sort((a, b) => {
    const aGroup = anchorGroupId !== undefined && a.groupId === anchorGroupId ? 1 : 0
    const bGroup = anchorGroupId !== undefined && b.groupId === anchorGroupId ? 1 : 0
    if (aGroup !== bGroup) return bGroup - aGroup
    const aOpener =
      (anchorTabId !== undefined && a.openerTabId === anchorTabId) ||
      (anchorOpenerTabId !== undefined && a.id === anchorOpenerTabId)
        ? 1
        : 0
    const bOpener =
      (anchorTabId !== undefined && b.openerTabId === anchorTabId) ||
      (anchorOpenerTabId !== undefined && b.id === anchorOpenerTabId)
        ? 1
        : 0
    if (aOpener !== bOpener) return bOpener - aOpener
    return Number(Boolean(b.active)) - Number(Boolean(a.active)) || (b.id ?? 0) - (a.id ?? 0)
  })[0]
}

/**
 * Compute behaviorally and structurally related pages (both open tabs and closed companions)
 * for a given foreground anchor, strictly scoped to the provided snapshot and openTabs boundary.
 */
export function getRelatedPages(
  snapshot: ActivitySnapshot,
  anchor: ContextAnchor,
  openTabs: chrome.tabs.Tab[],
  options?: ContextQueryOptions,
): ContextPageResult[] {
  const limit = options?.limit ?? DEFAULT_LIMIT
  if (limit <= 0) return []

  const anchorTab = anchor.tabId !== undefined ? openTabs.find(t => t.id === anchor.tabId) : undefined
  const expectedIncognito = anchorTab ? Boolean(anchorTab.incognito) : undefined
  const rawAnchorUrl = anchor.url ?? (anchorTab ? resolveTabUrl(anchorTab) : undefined)
  const anchorKey = rawAnchorUrl ? (normalizePageUrl(rawAnchorUrl) ?? undefined) : undefined
  const anchorGroupId =
    typeof anchor.groupId === 'number' && anchor.groupId >= 0
      ? anchor.groupId
      : typeof anchorTab?.groupId === 'number' && anchorTab.groupId >= 0
        ? anchorTab.groupId
        : undefined
  const anchorOpenerTabId =
    typeof anchor.openerTabId === 'number'
      ? anchor.openerTabId
      : typeof anchorTab?.openerTabId === 'number'
        ? anchorTab.openerTabId
        : undefined

  if (
    anchorKey === undefined &&
    anchor.tabId === undefined &&
    anchorGroupId === undefined &&
    anchorOpenerTabId === undefined
  ) {
    return []
  }

  const prepared = prepareSnapshot(snapshot, options?.now)
  const { now, segments, metaByKey, suppressedKeys, searchHubKeys, nonBridgingKeys } = prepared
  const openTabsByKey = indexOpenTabsByKey(openTabs, anchor.tabId, expectedIncognito)
  const dismissedKeys = options?.dismissedKeys

  const hasMatchingTabSegments =
    anchorKey !== undefined &&
    anchor.tabId !== undefined &&
    segments.some(seg => seg.key === anchorKey && seg.tabId === anchor.tabId)

  const nodeOf = (seg: ActivitySegment): string => {
    if (anchorKey !== undefined && seg.key === anchorKey) {
      if (hasMatchingTabSegments && seg.tabId !== undefined && seg.tabId !== anchor.tabId) {
        return `__other_tab__:${seg.tabId}:${seg.key}`
      }
      return anchorKey
    }
    return seg.key
  }

  const weightedDegree = new Map<string, number>()
  const episodeFreq = new Map<string, number>()
  const statsByKey = new Map<string, AnchorStats>()

  const getStats = (key: string): AnchorStats => {
    let stats = statsByKey.get(key)
    if (!stats) {
      stats = { directWeight: 0, pingPongWeight: 0, coOccurrenceWeight: 0, directTransitions: 0, episodeCount: 0 }
      statsByKey.set(key, stats)
    }
    return stats
  }

  // 1. Direct short-gap transitions
  for (let i = 0; i < segments.length - 1; i++) {
    const prev = segments[i]
    const curr = segments[i + 1]
    if (nonBridgingKeys.has(prev.key) || nonBridgingKeys.has(curr.key)) continue
    const prevNode = nodeOf(prev)
    const currNode = nodeOf(curr)
    if (prevNode === currNode) continue
    const gap = curr.enterAt - prev.leaveAt
    if (gap < 0 || gap > DIRECT_GAP_MS) continue

    const navFactor = prev.source === 'navigation' && curr.source === 'navigation' ? 0.65 : 1.0
    const w = Math.exp(-gap / DIRECT_TAU_MS) * navFactor * recencyDecay(now, curr.enterAt)
    weightedDegree.set(prevNode, (weightedDegree.get(prevNode) ?? 0) + w)
    weightedDegree.set(currNode, (weightedDegree.get(currNode) ?? 0) + w)

    if (anchorKey !== undefined) {
      if (prevNode === anchorKey && !currNode.startsWith('__other_tab__:')) {
        const stats = getStats(currNode)
        stats.directWeight += w
        stats.directTransitions += 1
      } else if (currNode === anchorKey && !prevNode.startsWith('__other_tab__:')) {
        const stats = getStats(prevNode)
        stats.directWeight += w
        stats.directTransitions += 1
      }
    }
  }

  // 2. Ping-pong bonus (A -> B -> A within 5 min)
  for (let i = 0; i < segments.length - 2; i++) {
    const s0 = segments[i]
    const s1 = segments[i + 1]
    const s2 = segments[i + 2]
    if (nonBridgingKeys.has(s0.key) || nonBridgingKeys.has(s1.key) || nonBridgingKeys.has(s2.key)) continue
    const n0 = nodeOf(s0)
    const n1 = nodeOf(s1)
    const n2 = nodeOf(s2)
    if (n0 !== n2 || n0 === n1) continue
    if (s2.enterAt - s0.leaveAt > PING_PONG_WINDOW_MS) continue

    const bonus = 2.5 * recencyDecay(now, s2.enterAt)
    weightedDegree.set(n0, (weightedDegree.get(n0) ?? 0) + bonus)
    weightedDegree.set(n1, (weightedDegree.get(n1) ?? 0) + bonus)

    if (anchorKey !== undefined) {
      if (n0 === anchorKey && !n1.startsWith('__other_tab__:')) {
        getStats(n1).pingPongWeight += bonus
      } else if (n1 === anchorKey && !n0.startsWith('__other_tab__:')) {
        getStats(n0).pingPongWeight += bonus
      }
    }
  }

  // 3. 5-minute contiguous episodes & co-occurrence
  const episodes = buildEpisodes(segments, nodeOf, nonBridgingKeys, searchHubKeys)
  accumulateEpisodeDegrees(episodes, now, weightedDegree, episodeFreq)

  if (anchorKey !== undefined) {
    for (const episode of episodes) {
      const anchorDwell = episode.nodes.get(anchorKey)
      if (anchorDwell === undefined || episode.nodes.size < 2) continue
      const decay = recencyDecay(now, episode.endAt)
      const denom = Math.max(1, episode.nodes.size - 1)
      const sqAnchor = Math.sqrt(Math.min(anchorDwell, CO_OCCURRENCE_CAP_MS) / CO_OCCURRENCE_CAP_MS)
      for (const [cand, candDwell] of episode.nodes) {
        if (cand === anchorKey || cand.startsWith('__other_tab__:')) continue
        const sqCand = Math.sqrt(Math.min(candDwell, CO_OCCURRENCE_CAP_MS) / CO_OCCURRENCE_CAP_MS)
        const coW = ((sqAnchor * sqCand) / denom) * decay
        const stats = getStats(cand)
        stats.coOccurrenceWeight += coW
        stats.episodeCount += 1
      }
    }
  }

  // 4. Structural links from openTabs and event metadata
  const openerKeys = new Set<string>()
  const groupKeys = new Set<string>()

  for (const [key, tabs] of openTabsByKey) {
    if (key === anchorKey || nonBridgingKeys.has(key)) continue
    for (const tab of tabs) {
      if (
        (anchor.tabId !== undefined && tab.openerTabId === anchor.tabId) ||
        (anchorOpenerTabId !== undefined && tab.id === anchorOpenerTabId)
      ) {
        openerKeys.add(key)
      }
      if (anchorGroupId !== undefined && typeof tab.groupId === 'number' && tab.groupId === anchorGroupId) {
        groupKeys.add(key)
      }
    }
  }

  if (anchor.tabId !== undefined || anchorOpenerTabId !== undefined || anchorGroupId !== undefined) {
    for (const seg of segments) {
      if (seg.key === anchorKey || nonBridgingKeys.has(seg.key)) continue
      if (
        (anchor.tabId !== undefined && seg.openerTabId === anchor.tabId) ||
        (anchorOpenerTabId !== undefined && seg.tabId === anchorOpenerTabId)
      ) {
        openerKeys.add(seg.key)
      }
      if (anchorGroupId !== undefined && seg.groupId === anchorGroupId) {
        groupKeys.add(seg.key)
      }
    }
  }

  // 5. Score candidates, apply confidence gate, and resolve to live tab or closed companion
  const candidateKeys = new Set<string>([...statsByKey.keys(), ...openerKeys, ...groupKeys])
  const totalEpisodes = Math.max(1, episodes.length)
  const anchorDegree = anchorKey !== undefined ? (weightedDegree.get(anchorKey) ?? 0) : 0
  const results: ContextPageResult[] = []

  for (const candidateKey of candidateKeys) {
    if (candidateKey === anchorKey || candidateKey.startsWith('__other_tab__:')) continue
    if (suppressedKeys.has(candidateKey) || nonBridgingKeys.has(candidateKey)) continue
    if (dismissedKeys?.has(candidateKey)) continue

    const stats = statsByKey.get(candidateKey)
    const hasOpener = openerKeys.has(candidateKey)
    const hasGroup = groupKeys.has(candidateKey)
    const hasStructuralLink = hasOpener || hasGroup

    const directTransitions = stats?.directTransitions ?? 0
    const episodeCount = stats?.episodeCount ?? 0
    if (!hasStructuralLink && directTransitions < 1 && episodeCount < 2) continue

    const rawBehavioral = stats ? stats.directWeight + stats.pingPongWeight + stats.coOccurrenceWeight : 0
    const candidateDegree = weightedDegree.get(candidateKey) ?? 0
    let dampenedBehavioral = 0
    if (rawBehavioral > 0 && anchorDegree > 0 && candidateDegree > 0) {
      const idf = Math.log(1 + totalEpisodes / Math.max(1, episodeFreq.get(candidateKey) ?? 1))
      dampenedBehavioral = (rawBehavioral / Math.sqrt(anchorDegree * candidateDegree)) * idf ** 0.35
    }

    const structuralBoost = (hasGroup ? 3.5 : 0) + (hasOpener ? 3.0 : 0)
    const score = dampenedBehavioral + structuralBoost
    if (score < MIN_CONFIDENCE_SCORE) continue

    let reason: RelatedPageReason
    if (hasGroup) reason = 'group'
    else if (hasOpener) reason = 'opener'
    else if (
      stats &&
      stats.pingPongWeight > 0 &&
      stats.pingPongWeight >= stats.directWeight &&
      stats.pingPongWeight >= stats.coOccurrenceWeight
    ) {
      reason = 'ping-pong'
    } else if (directTransitions >= 1) reason = 'direct-switch'
    else reason = 'co-occurrence'

    const liveTabs = openTabsByKey.get(candidateKey)
    const pageMeta = metaByKey.get(candidateKey)

    if (liveTabs && liveTabs.length > 0) {
      const tab = pickBestLiveTab(liveTabs, anchor.tabId, anchorGroupId, anchorOpenerTabId)
      const tabUrl = resolveTabUrl(tab)
      results.push({
        canonicalKey: candidateKey,
        url: tabUrl || pageMeta?.url || candidateKey,
        title: tab.title?.trim() || pageMeta?.title.trim() || fallbackTitle(candidateKey),
        isOpen: true,
        ...(typeof tab.id === 'number' ? { tabId: tab.id } : {}),
        ...(typeof tab.windowId === 'number' ? { windowId: tab.windowId } : {}),
        ...(tab.favIconUrl ? { iconUrl: tab.favIconUrl } : {}),
        ...(pageMeta?.lastVisitTime ? { lastVisitTime: pageMeta.lastVisitTime } : {}),
        score,
        reason,
      })
    } else if (pageMeta) {
      results.push({
        canonicalKey: candidateKey,
        url: pageMeta.url,
        title: pageMeta.title.trim() || fallbackTitle(candidateKey),
        isOpen: false,
        lastVisitTime: pageMeta.lastVisitTime,
        score,
        reason,
      })
    }
  }

  return results
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.isOpen) - Number(a.isOpen) ||
        (b.lastVisitTime ?? 0) - (a.lastVisitTime ?? 0) ||
        a.canonicalKey.localeCompare(b.canonicalKey),
    )
    .slice(0, limit)
}

/**
 * Smart MRU / Browser Alt+Tab list: walks foreground enter events in reverse chronological order,
 * resolves open tabs vs closed pages, skips current tab/page and redirect interstitials, and
 * de-prioritizes sub-second closed pass-through blips when real stays exist.
 */
export function getRecentSwitchPages(
  snapshot: ActivitySnapshot,
  currentTab: Pick<chrome.tabs.Tab, 'id' | 'url' | 'pendingUrl' | 'incognito'> | null | undefined,
  openTabs: chrome.tabs.Tab[],
  options?: ContextQueryOptions,
): RecentSwitchPage[] {
  const limit = options?.limit ?? DEFAULT_LIMIT
  if (limit <= 0) return []

  const now = options?.now ?? snapshot.now
  const currentTabId = currentTab?.id
  const currentRawUrl = currentTab ? resolveTabUrl(currentTab as chrome.tabs.Tab) : ''
  const currentKey = currentRawUrl ? (normalizePageUrl(currentRawUrl) ?? undefined) : undefined
  const expectedIncognito = currentTab?.incognito !== undefined ? Boolean(currentTab.incognito) : undefined
  const dismissedKeys = options?.dismissedKeys

  const prepared = prepareSnapshot(snapshot, now)
  const { pageById, suppressedKeys } = prepared

  const openTabById = new Map<number, chrome.tabs.Tab>()
  const openTabsByKey = new Map<string, chrome.tabs.Tab[]>()
  for (const tab of openTabs) {
    if (currentTabId !== undefined && tab.id === currentTabId) continue
    if (expectedIncognito !== undefined && Boolean(tab.incognito) !== expectedIncognito) continue
    const key = normalizePageUrl(resolveTabUrl(tab))
    if (!key) continue
    if (typeof tab.id === 'number') openTabById.set(tab.id, tab)
    const list = openTabsByKey.get(key)
    if (list) list.push(tab)
    else openTabsByKey.set(key, [tab])
  }

  const leaves = new Map<string, ActivitySnapshot['events'][number]>()
  const enters: ActivitySnapshot['events'][number][] = []
  for (const event of snapshot.events) {
    if (!Number.isFinite(event.at) || event.at > now) continue
    if (event.type === 'enter') {
      enters.push(event)
    } else {
      const prev = leaves.get(event.viewId)
      if (!prev || event.at < prev.at) leaves.set(event.viewId, event)
    }
  }
  enters.sort((a, b) => b.at - a.at || b.id - a.id)

  const seenTabIds = new Set<number>()
  const seenKeys = new Set<string>()
  const primary: RecentSwitchPage[] = []
  const blips: RecentSwitchPage[] = []

  for (const enter of enters) {
    if (currentTabId !== undefined && enter.tabId === currentTabId) continue
    const page = pageById.get(enter.pageId)
    if (!page) continue
    const canonicalKey = page.key
    if (currentKey !== undefined && canonicalKey === currentKey) continue
    if (suppressedKeys.has(canonicalKey)) continue
    if (dismissedKeys?.has(canonicalKey)) continue

    const leave = leaves.get(enter.viewId)
    let dwellMs: number | undefined
    if (leave && leave.pageId === enter.pageId && leave.at >= enter.at) {
      dwellMs = leave.at - enter.at
    } else if (enter.viewId === snapshot.activeViewId) {
      dwellMs = Math.max(0, now - enter.at)
    }

    let matchedTab: chrome.tabs.Tab | undefined
    if (typeof enter.tabId === 'number') {
      const candidateTab = openTabById.get(enter.tabId)
      if (candidateTab && normalizePageUrl(resolveTabUrl(candidateTab)) === canonicalKey) {
        matchedTab = candidateTab
      }
    } else {
      const matchingTabs = openTabsByKey.get(canonicalKey)
      if (matchingTabs && matchingTabs.length > 0) {
        matchedTab = matchingTabs.find(t => typeof t.id === 'number' && !seenTabIds.has(t.id)) ?? matchingTabs[0]
      }
    }

    if (matchedTab) {
      if (typeof matchedTab.id === 'number') {
        if (seenTabIds.has(matchedTab.id)) continue
        seenTabIds.add(matchedTab.id)
      } else if (seenKeys.has(canonicalKey)) {
        continue
      }
      seenKeys.add(canonicalKey)
      primary.push({
        canonicalKey,
        url: resolveTabUrl(matchedTab) || page.url,
        title: matchedTab.title?.trim() || page.title.trim() || fallbackTitle(canonicalKey),
        isOpen: true,
        ...(typeof matchedTab.id === 'number' ? { tabId: matchedTab.id } : {}),
        ...(typeof matchedTab.windowId === 'number' ? { windowId: matchedTab.windowId } : {}),
        ...(matchedTab.favIconUrl ? { iconUrl: matchedTab.favIconUrl } : {}),
        lastVisitTime: enter.at,
        ...(dwellMs !== undefined ? { dwellMs } : {}),
      })
    } else {
      if (seenKeys.has(canonicalKey)) continue
      seenKeys.add(canonicalKey)
      const entry: RecentSwitchPage = {
        canonicalKey,
        url: page.url,
        title: page.title.trim() || fallbackTitle(canonicalKey),
        isOpen: false,
        lastVisitTime: enter.at,
        ...(dwellMs !== undefined ? { dwellMs } : {}),
      }
      if (dwellMs !== undefined && dwellMs < 1000) blips.push(entry)
      else primary.push(entry)
    }
  }

  return [...primary, ...blips].slice(0, limit)
}

/**
 * Pure local foundation for L3 task clustering: groups pages connected by hub-dampened
 * behavioral affinity and tab structural links using deterministic label propagation.
 */
export function discoverTaskClusters(
  snapshot: ActivitySnapshot,
  openTabs: chrome.tabs.Tab[] = [],
  options?: ClusterDiscoveryOptions,
): TaskCluster[] {
  const minSize = options?.minSize ?? 2
  const dismissedKeys = options?.dismissedKeys
  const prepared = prepareSnapshot(snapshot, options?.now)
  const { now, segments, metaByKey, suppressedKeys, searchHubKeys, nonBridgingKeys } = prepared
  const openTabsByKey = indexOpenTabsByKey(openTabs)

  const pairStats = new Map<
    string,
    {
      u: string
      v: string
      rawWeight: number
      structuralWeight: number
      directTransitions: number
      episodeCount: number
    }
  >()
  const weightedDegree = new Map<string, number>()
  const episodeFreq = new Map<string, number>()
  const nodes = new Set<string>()

  const getPair = (a: string, b: string) => {
    const [u, v] = a < b ? [a, b] : [b, a]
    const id = `${u}\0${v}`
    let entry = pairStats.get(id)
    if (!entry) {
      entry = { u, v, rawWeight: 0, structuralWeight: 0, directTransitions: 0, episodeCount: 0 }
      pairStats.set(id, entry)
    }
    return entry
  }

  const addNode = (key: string) => {
    if (!nonBridgingKeys.has(key) && !dismissedKeys?.has(key)) nodes.add(key)
  }

  // 1. Direct short-gap transitions
  for (let i = 0; i < segments.length - 1; i++) {
    const prev = segments[i]
    const curr = segments[i + 1]
    if (nonBridgingKeys.has(prev.key) || nonBridgingKeys.has(curr.key)) continue
    if (dismissedKeys?.has(prev.key) || dismissedKeys?.has(curr.key)) continue
    if (prev.key === curr.key) continue
    const gap = curr.enterAt - prev.leaveAt
    if (gap < 0 || gap > DIRECT_GAP_MS) continue

    addNode(prev.key)
    addNode(curr.key)
    const navFactor = prev.source === 'navigation' && curr.source === 'navigation' ? 0.65 : 1.0
    const w = Math.exp(-gap / DIRECT_TAU_MS) * navFactor * recencyDecay(now, curr.enterAt)
    weightedDegree.set(prev.key, (weightedDegree.get(prev.key) ?? 0) + w)
    weightedDegree.set(curr.key, (weightedDegree.get(curr.key) ?? 0) + w)
    const pair = getPair(prev.key, curr.key)
    pair.rawWeight += w
    pair.directTransitions += 1
  }

  // 2. Ping-pong bonus
  for (let i = 0; i < segments.length - 2; i++) {
    const s0 = segments[i]
    const s1 = segments[i + 1]
    const s2 = segments[i + 2]
    if (nonBridgingKeys.has(s0.key) || nonBridgingKeys.has(s1.key) || nonBridgingKeys.has(s2.key)) continue
    if (dismissedKeys?.has(s0.key) || dismissedKeys?.has(s1.key)) continue
    if (s0.key !== s2.key || s0.key === s1.key) continue
    if (s2.enterAt - s0.leaveAt > PING_PONG_WINDOW_MS) continue

    addNode(s0.key)
    addNode(s1.key)
    const bonus = 2.5 * recencyDecay(now, s2.enterAt)
    weightedDegree.set(s0.key, (weightedDegree.get(s0.key) ?? 0) + bonus)
    weightedDegree.set(s1.key, (weightedDegree.get(s1.key) ?? 0) + bonus)
    getPair(s0.key, s1.key).rawWeight += bonus
  }

  // 3. 5-minute episodes
  const episodes = buildEpisodes(segments, seg => seg.key, nonBridgingKeys, searchHubKeys)
  accumulateEpisodeDegrees(episodes, now, weightedDegree, episodeFreq)
  for (const episode of episodes) {
    const keys = [...episode.nodes.keys()].filter(k => !dismissedKeys?.has(k))
    if (keys.length < 2) continue
    const decay = recencyDecay(now, episode.endAt)
    const denom = Math.max(1, episode.nodes.size - 1)
    for (let i = 0; i < keys.length; i++) {
      const a = keys[i]
      addNode(a)
      const sqA = Math.sqrt(Math.min(episode.nodes.get(a)!, CO_OCCURRENCE_CAP_MS) / CO_OCCURRENCE_CAP_MS)
      for (let j = i + 1; j < keys.length; j++) {
        const b = keys[j]
        const sqB = Math.sqrt(Math.min(episode.nodes.get(b)!, CO_OCCURRENCE_CAP_MS) / CO_OCCURRENCE_CAP_MS)
        const pair = getPair(a, b)
        pair.rawWeight += ((sqA * sqB) / denom) * decay
        pair.episodeCount += 1
      }
    }
  }

  // 4. Structural edges from openTabs (groupId and openerTabId)
  const tabsByGroup = new Map<number, string[]>()
  const tabKeyById = new Map<number, string>()
  for (const [key, tabs] of openTabsByKey) {
    if (nonBridgingKeys.has(key) || dismissedKeys?.has(key)) continue
    for (const tab of tabs) {
      if (typeof tab.id === 'number') tabKeyById.set(tab.id, key)
      if (typeof tab.groupId === 'number' && tab.groupId >= 0) {
        const list = tabsByGroup.get(tab.groupId)
        if (list) list.push(key)
        else tabsByGroup.set(tab.groupId, [key])
      }
    }
  }
  for (const groupKeys of tabsByGroup.values()) {
    const unique = [...new Set(groupKeys)]
    for (let i = 0; i < unique.length; i++) {
      addNode(unique[i])
      for (let j = i + 1; j < unique.length; j++) {
        addNode(unique[j])
        getPair(unique[i], unique[j]).structuralWeight += 3.5
      }
    }
  }
  for (const [key, tabs] of openTabsByKey) {
    if (nonBridgingKeys.has(key) || dismissedKeys?.has(key)) continue
    for (const tab of tabs) {
      if (typeof tab.openerTabId !== 'number') continue
      const parentKey = tabKeyById.get(tab.openerTabId)
      if (!parentKey || parentKey === key) continue
      addNode(key)
      addNode(parentKey)
      getPair(key, parentKey).structuralWeight += 3.0
    }
  }

  // 5. Build dampened adjacency list
  const totalEpisodes = Math.max(1, episodes.length)
  const adj = new Map<string, Array<{ neighbor: string; weight: number }>>()
  for (const node of nodes) adj.set(node, [])

  for (const pair of pairStats.values()) {
    const hasStructural = pair.structuralWeight > 0
    if (!hasStructural && pair.directTransitions < 1 && pair.episodeCount < 2) continue
    let weight = pair.structuralWeight
    const degU = weightedDegree.get(pair.u) ?? 0
    const degV = weightedDegree.get(pair.v) ?? 0
    if (pair.rawWeight > 0 && degU > 0 && degV > 0) {
      const idfU = Math.log(1 + totalEpisodes / Math.max(1, episodeFreq.get(pair.u) ?? 1))
      const idfV = Math.log(1 + totalEpisodes / Math.max(1, episodeFreq.get(pair.v) ?? 1))
      weight += (pair.rawWeight / Math.sqrt(degU * degV)) * Math.sqrt(idfU * idfV) ** 0.35
    }
    if (weight < MIN_CONFIDENCE_SCORE) continue
    adj.get(pair.u)!.push({ neighbor: pair.v, weight })
    adj.get(pair.v)!.push({ neighbor: pair.u, weight })
  }

  // 6. Deterministic weighted label propagation
  const sortedNodes = [...nodes].sort()
  const label = new Map<string, string>(sortedNodes.map(n => [n, n]))
  for (let iter = 0; iter < 15; iter++) {
    let changed = false
    for (const node of sortedNodes) {
      const neighbors = adj.get(node)!
      if (neighbors.length === 0) continue
      const labelWeights = new Map<string, number>()
      for (const { neighbor, weight } of neighbors) {
        const l = label.get(neighbor)!
        labelWeights.set(l, (labelWeights.get(l) ?? 0) + weight)
      }
      let bestLabel = label.get(node)!
      let bestWeight = -1
      for (const [l, w] of labelWeights) {
        if (w > bestWeight || (w === bestWeight && l < bestLabel)) {
          bestWeight = w
          bestLabel = l
        }
      }
      if (bestLabel !== label.get(node)) {
        label.set(node, bestLabel)
        changed = true
      }
    }
    if (!changed) break
  }

  const groups = new Map<string, string[]>()
  for (const node of sortedNodes) {
    if (suppressedKeys.has(node)) continue
    const l = label.get(node)!
    const list = groups.get(l)
    if (list) list.push(node)
    else groups.set(l, [node])
  }

  const clusters: TaskCluster[] = []
  for (const memberKeys of groups.values()) {
    if (memberKeys.length < minSize) continue
    const pages: TaskClusterPage[] = []
    const domainSet = new Set<string>()
    let openCount = 0
    let closedCount = 0
    let totalDwellMs = 0
    let lastActiveAt = 0

    for (const key of memberKeys) {
      const liveTabs = openTabsByKey.get(key)
      const meta = metaByKey.get(key)
      const isOpen = Boolean(liveTabs && liveTabs.length > 0)
      const tab = liveTabs?.[0]
      const dwellMs = meta?.totalDwellMs ?? 0
      const lastVisitTime = meta?.lastVisitTime ?? now
      const hostname = meta?.hostname || analyzeCanonicalKey(key).hostname

      if (isOpen) openCount += 1
      else closedCount += 1
      totalDwellMs += dwellMs
      if (lastVisitTime > lastActiveAt) lastActiveAt = lastVisitTime
      if (hostname) domainSet.add(hostname)

      pages.push({
        canonicalKey: key,
        url: (tab ? resolveTabUrl(tab) : undefined) || meta?.url || key,
        title: tab?.title?.trim() || meta?.title.trim() || fallbackTitle(key),
        isOpen,
        ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {}),
        ...(typeof tab?.windowId === 'number' ? { windowId: tab.windowId } : {}),
        ...(tab?.favIconUrl ? { iconUrl: tab.favIconUrl } : {}),
        lastVisitTime,
        dwellMs,
      })
    }

    pages.sort(
      (a, b) =>
        Number(b.isOpen) - Number(a.isOpen) ||
        b.dwellMs - a.dwellMs ||
        b.lastVisitTime - a.lastVisitTime ||
        a.canonicalKey.localeCompare(b.canonicalKey),
    )

    const domains = [...domainSet].sort()
    clusters.push({
      id: `cluster:${pages[0].canonicalKey}`,
      pages,
      openCount,
      closedCount,
      totalDwellMs,
      domainCount: domains.length,
      domains,
      lastActiveAt,
    })
  }

  return clusters.sort(
    (a, b) =>
      Number(b.openCount > 0) - Number(a.openCount > 0) ||
      b.lastActiveAt - a.lastActiveAt ||
      b.totalDwellMs - a.totalDwellMs ||
      a.id.localeCompare(b.id),
  )
}
