import { getRelatedPages, type RelatedPageReason } from './context'
import { normalizePageUrl, type ActivitySnapshot } from './model'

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
  maxSuggestions?: number
  now?: number
}

type EligibleTab = SuggestedGroupTab & {
  index: number
  rawTab: chrome.tabs.Tab
}

type ClusterEdge = {
  u: number
  v: number
  score: number
  reason: RelatedPageReason
}

const DEFAULT_MAX_SUGGESTIONS = 5
const MAX_CLUSTER_SIZE = 8
const MAX_SUGGESTED_TITLE_LENGTH = 20

const EXCLUDED_PATH_RE = /^\/search\/?$|\/redirect(?:\/|$)/i
const LEADING_STATUS_RE = /^[\s💤🌙🔔●•]+/u
const LEADING_PREFIX_RE = /^(?:\[draft\]|draft:|wip:)\s*/i
const LEADING_DATE_RE = /^(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:\s*[:\-–|]\s*|\s+|$)|\d{2}\/\d{1,2}:(?:\s*[:\-–|]?\s*))/
const TRAILING_SITE_SUFFIX_RE =
  /(?:\s+[–-]\s+(?:Dropbox Paper|Google 表格|Google Docs|Google Slides|GitHub|Google 搜索|Google Search)|\s+·\s+(?:GitLab|Metabase)|\s+›\s+Overview|\s+\|\s+(?:Slack|Notion))\s*$/i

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

function isExcludedPath(canonicalKey: string): boolean {
  try {
    return EXCLUDED_PATH_RE.test(new URL(canonicalKey).pathname)
  } catch {
    return false
  }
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
 * draft/WIP prefixes, leading dates, and common trailing site suffixes.
 */
export function cleanSuggestedGroupTitle(rawTitle: string, fallbackHost?: string): string {
  let cleaned = rawTitle.trim()
  let previous = ''
  while (cleaned !== previous) {
    previous = cleaned
    cleaned = cleaned
      .replace(LEADING_STATUS_RE, '')
      .replace(LEADING_PREFIX_RE, '')
      .replace(LEADING_DATE_RE, '')
      .replace(LEADING_STATUS_RE, '')
      .trim()
  }

  previous = ''
  while (cleaned !== previous) {
    previous = cleaned
    cleaned = cleaned.replace(TRAILING_SITE_SUFFIX_RE, '').trim()
  }

  if (!cleaned) {
    const fallback = fallbackHost?.trim() || 'New Group'
    return capTitleLength(fallback)
  }
  return capTitleLength(cleaned)
}

function computeDwellByKey(snapshot: ActivitySnapshot, now: number): Map<string, number> {
  const pageKeyById = new Map<number, string>()
  for (const page of snapshot.pages) {
    const key = normalizePageUrl(page.url) ?? page.key
    pageKeyById.set(page.id, key)
  }

  const enters = new Map<string, ActivitySnapshot['events'][number]>()
  const leaves = new Map<string, ActivitySnapshot['events'][number]>()
  for (const event of snapshot.events) {
    if (!Number.isFinite(event.at) || event.at > now) continue
    const bucket = event.type === 'enter' ? enters : leaves
    const prev = bucket.get(event.viewId)
    if (!prev || event.at < prev.at) bucket.set(event.viewId, event)
  }

  const dwellByKey = new Map<string, number>()
  for (const [viewId, enter] of enters) {
    const key = pageKeyById.get(enter.pageId)
    if (!key) continue
    const leave = leaves.get(viewId)
    const leaveAt = leave?.at ?? (viewId === snapshot.activeViewId ? now : undefined)
    if (leaveAt === undefined || (leave && leave.pageId !== enter.pageId) || leaveAt < enter.at) continue
    dwellByKey.set(key, (dwellByKey.get(key) ?? 0) + (leaveAt - enter.at))
  }
  return dwellByKey
}

function reasonPriority(reason: RelatedPageReason): number {
  if (reason === 'opener') return 3
  if (reason === 'ping-pong') return 2
  return 1
}

function partitionLargeComponent(
  componentIds: number[],
  adjacency: Map<number, Array<{ neighborId: number; score: number }>>,
): number[][] {
  if (componentIds.length <= MAX_CLUSTER_SIZE) return [componentIds]

  const weightedDegree = new Map<number, number>()
  for (const id of componentIds) {
    const sum = (adjacency.get(id) ?? []).reduce((acc, edge) => acc + edge.score, 0)
    weightedDegree.set(id, sum)
  }

  const unassigned = new Set(componentIds)
  const clusters: number[][] = []

  while (unassigned.size > 0) {
    const seed = [...unassigned].sort((a, b) => (weightedDegree.get(b) ?? 0) - (weightedDegree.get(a) ?? 0) || a - b)[0]
    const cluster = [seed]
    unassigned.delete(seed)

    while (cluster.length < MAX_CLUSTER_SIZE) {
      let bestNeighbor: number | undefined
      let bestWeight = -1
      for (const candidate of unassigned) {
        let weightToCluster = 0
        for (const edge of adjacency.get(candidate) ?? []) {
          if (cluster.includes(edge.neighborId)) weightToCluster += edge.score
        }
        if (weightToCluster <= 0) continue
        if (
          weightToCluster > bestWeight ||
          (weightToCluster === bestWeight && candidate < (bestNeighbor ?? Infinity))
        ) {
          bestWeight = weightToCluster
          bestNeighbor = candidate
        }
      }
      if (bestNeighbor === undefined) break
      cluster.push(bestNeighbor)
      unassigned.delete(bestNeighbor)
    }
    clusters.push(cluster)
  }

  return clusters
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

/**
 * Compute single-window smart tab group suggestions:
 * Step A matches ungrouped tabs to existing groups (join), and Step B clusters
 * remaining ungrouped tabs into candidate new groups (create).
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
  const windowId = windowTabs.find(t => typeof t.windowId === 'number')?.windowId ?? existingGroups[0]?.windowId
  if (windowId === undefined) return []

  const expectedIncognito = Boolean(windowTabs[0].incognito)
  const scopedTabs = windowTabs.filter(
    t => (t.windowId === undefined || t.windowId === windowId) && Boolean(t.incognito) === expectedIncognito,
  )
  if (scopedTabs.length === 0) return []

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
    if (!canonicalKey || isExcludedPath(canonicalKey)) continue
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

  // Step A: Match ungrouped tabs to existing groups in this window.
  const activeGroups = existingGroups
    .filter(group => group.windowId === windowId && (groupedTabsByGroupId.get(group.id)?.length ?? 0) >= 1)
    .map(group => {
      const members = groupedTabsByGroupId.get(group.id)!
      const tabIds = new Set<number>()
      const canonicalKeys = new Set<string>()
      for (const member of members) {
        if (typeof member.id === 'number') tabIds.add(member.id)
        const key = normalizePageUrl(resolveTabUrl(member))
        if (key) canonicalKeys.add(key)
      }
      return { group, members, tabIds, canonicalKeys }
    })

  const joinMatches = new Map<number, { group: TabGroupInfo; tabs: EligibleTab[]; score: number }>()
  const assignedTabIds = new Set<number>()

  if (activeGroups.length > 0) {
    const relatedLimit = Math.max(20, scopedTabs.length)
    for (const orphan of ungroupedTabs) {
      const related = getRelatedPages(
        snapshot,
        { tabId: orphan.tabId, url: orphan.url, openerTabId: orphan.rawTab.openerTabId },
        scopedTabs,
        { now, limit: relatedLimit },
      )

      let bestTarget: (typeof activeGroups)[number] | undefined
      let bestScore = 0

      for (const candidate of activeGroups) {
        const hasOpenerLink =
          (typeof orphan.rawTab.openerTabId === 'number' && candidate.tabIds.has(orphan.rawTab.openerTabId)) ||
          candidate.members.some(member => member.openerTabId === orphan.tabId)
        const hasCanonicalLink = candidate.canonicalKeys.has(orphan.canonicalKey)
        const structuralScore = (hasOpenerLink ? 3.0 : 0) + (hasCanonicalLink ? 3.5 : 0)

        let bestBehavioral = 0
        let behavioralSum = 0
        let behavioralCount = 0
        for (const item of related) {
          if (!item.isOpen) continue
          const inGroup =
            (typeof item.tabId === 'number' && candidate.tabIds.has(item.tabId)) ||
            candidate.canonicalKeys.has(item.canonicalKey)
          if (!inGroup) continue

          const pureBehavioral = Math.max(
            0,
            item.score - (item.reason === 'opener' ? 3.0 : item.reason === 'group' ? 3.5 : 0),
          )
          if (pureBehavioral <= 0) continue
          behavioralSum += pureBehavioral
          behavioralCount += 1
          if (pureBehavioral > bestBehavioral) bestBehavioral = pureBehavioral
        }

        const qualifies = structuralScore > 0 || bestBehavioral >= 0.25 || behavioralCount >= 2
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

  // Step B: Cluster remaining ungrouped tabs into new group suggestions.
  const remaining = ungroupedTabs.filter(tab => !assignedTabIds.has(tab.tabId))
  const createCandidates: Array<{
    fingerprint: string
    suggestedTitle: string
    tabs: SuggestedGroupTab[]
    score: number
  }> = []

  if (remaining.length >= 2) {
    const remainingRaw = remaining.map(t => t.rawTab)
    const remainingById = new Map(remaining.map(t => [t.tabId, t]))
    const edgeMap = new Map<string, ClusterEdge>()
    const relatedLimit = Math.max(20, remaining.length)

    for (const tab of remaining) {
      const related = getRelatedPages(
        snapshot,
        { tabId: tab.tabId, url: tab.url, openerTabId: tab.rawTab.openerTabId },
        remainingRaw,
        { now, limit: relatedLimit },
      )
      for (const item of related) {
        if (item.reason !== 'opener' && item.score < 0.2) continue
        const targetIds =
          typeof item.tabId === 'number' && remainingById.has(item.tabId)
            ? [item.tabId]
            : remaining.filter(t => t.canonicalKey === item.canonicalKey && t.tabId !== tab.tabId).map(t => t.tabId)

        for (const targetId of targetIds) {
          if (targetId === tab.tabId) continue
          const [u, v] = tab.tabId < targetId ? [tab.tabId, targetId] : [targetId, tab.tabId]
          const edgeKey = `${u}:${v}`
          const existing = edgeMap.get(edgeKey)
          if (!existing) {
            edgeMap.set(edgeKey, { u, v, score: item.score, reason: item.reason })
          } else {
            existing.score = Math.max(existing.score, item.score)
            if (reasonPriority(item.reason) > reasonPriority(existing.reason)) {
              existing.reason = item.reason
            }
          }
        }
      }
    }

    const adjacency = new Map<number, Array<{ neighborId: number; score: number }>>()
    for (const tab of remaining) adjacency.set(tab.tabId, [])
    for (const edge of edgeMap.values()) {
      adjacency.get(edge.u)!.push({ neighborId: edge.v, score: edge.score })
      adjacency.get(edge.v)!.push({ neighborId: edge.u, score: edge.score })
    }

    const visited = new Set<number>()
    const components: number[][] = []
    for (const tab of remaining) {
      if (visited.has(tab.tabId)) continue
      const queue = [tab.tabId]
      visited.add(tab.tabId)
      const component: number[] = []
      while (queue.length > 0) {
        const current = queue.shift()!
        component.push(current)
        for (const { neighborId } of adjacency.get(current) ?? []) {
          if (!visited.has(neighborId)) {
            visited.add(neighborId)
            queue.push(neighborId)
          }
        }
      }
      if (component.length >= 2) {
        components.push(...partitionLargeComponent(component, adjacency))
      }
    }

    const dwellByKey = computeDwellByKey(snapshot, now)

    for (const clusterIds of components) {
      if (clusterIds.length < 2) continue
      const clusterSet = new Set(clusterIds)
      const clusterTabs = clusterIds
        .map(id => remainingById.get(id)!)
        .sort((a, b) => a.index - b.index || a.tabId - b.tabId)
      const uniqueKeys = [...new Set(clusterTabs.map(t => t.canonicalKey))].sort()
      if (uniqueKeys.length < 2) continue

      const internalEdges = [...edgeMap.values()].filter(edge => clusterSet.has(edge.u) && clusterSet.has(edge.v))
      if (internalEdges.length === 0) continue

      const distinctHosts = new Set(clusterTabs.map(t => t.host).filter(Boolean)).size
      const hasStrongEdge = internalEdges.some(
        edge => edge.reason === 'opener' || edge.reason === 'ping-pong' || edge.score >= 0.25,
      )
      const passesQualityGate =
        clusterTabs.length >= 3 || (clusterTabs.length >= 2 && distinctHosts >= 2 && hasStrongEdge)
      if (!passesQualityGate) continue

      const fingerprint = `create:${uniqueKeys.join('|')}`
      if (dismissed?.has(fingerprint)) continue

      const anchor = pickAnchorTab(clusterTabs, dwellByKey)
      const suggestedTitle = cleanSuggestedGroupTitle(anchor.title, anchor.host)
      const score = internalEdges.reduce((sum, edge) => sum + edge.score, 0)

      createCandidates.push({
        fingerprint,
        suggestedTitle,
        tabs: clusterTabs.map(toSuggestedTab),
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
