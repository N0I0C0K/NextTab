export type HostPairStat = {
  pos: number
  neg: number
  updatedAt: number
}

export type RejectStat = {
  count: number
  updatedAt: number
}

export type TabGroupLearnerState = {
  version: 1
  tau: number
  hostPairs: Record<string, HostPairStat>
  urlRejects: Record<string, RejectStat>
  hostRejects: Record<string, RejectStat>
}

export type LearnerTabRef = {
  canonicalKey: string
  host: string
}

export const DEFAULT_TAU = 0.7
export const MIN_TAU = 0.55
export const MAX_TAU = 0.85
export const LEARNER_HALF_LIFE_MS = 14 * 24 * 3_600_000
export const MAX_HOST_PAIRS = 150
export const MAX_URL_REJECTS = 200
export const MAX_HOST_REJECTS = 100

const LEADING_NOISE_RE = /^[\s💤🌙🔔●•]+|^(?:\(\d+\+?\)|\[\d+\+?\])\s*|^(?:\[draft\]|draft:|wip:)\s*/iu
const TRAILING_SEP_RE = /^(.*)\s+(?:[–—|·›]|-)\s+([^–—|·›-]+)$/
const TAIL_PUNCT_RE = /[。！？!?，,;；]/
const TICKET_ID_RE = /\b([A-Z]{2,10}-\d{2,6})\b/g
const ISSUE_HASH_RE = /(?:^|[\s(/])([!#]\d{3,7})(?=$|[\s)/,:])/g
const ASCII_TOKEN_RE = /[a-z0-9]{2,}/g
const CJK_SEQ_RE = /[\u4e00-\u9fff]+/g
const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'from', 'overview', 'draft', 'rfc', 'doc'])

export function createEmptyLearnerState(): TabGroupLearnerState {
  return {
    version: 1,
    tau: DEFAULT_TAU,
    hostPairs: {},
    urlRejects: {},
    hostRejects: {},
  }
}

export function normalizeLearnerState(raw?: Partial<TabGroupLearnerState> | null): TabGroupLearnerState {
  const empty = createEmptyLearnerState()
  if (!raw || typeof raw !== 'object') return empty
  const tau = typeof raw.tau === 'number' && Number.isFinite(raw.tau) ? clampTau(raw.tau) : DEFAULT_TAU
  return {
    version: 1,
    tau,
    hostPairs: raw.hostPairs && typeof raw.hostPairs === 'object' ? { ...raw.hostPairs } : {},
    urlRejects: raw.urlRejects && typeof raw.urlRejects === 'object' ? { ...raw.urlRejects } : {},
    hostRejects: raw.hostRejects && typeof raw.hostRejects === 'object' ? { ...raw.hostRejects } : {},
  }
}

function clampTau(value: number): number {
  return Math.max(MIN_TAU, Math.min(MAX_TAU, Math.round(value * 1000) / 1000))
}

export function pairHostKey(hostA: string, hostB: string): string {
  return hostA <= hostB ? `${hostA}|${hostB}` : `${hostB}|${hostA}`
}

function decayFactor(updatedAt: number, now: number): number {
  const elapsed = Math.max(0, now - updatedAt)
  return elapsed === 0 ? 1 : 2 ** (-elapsed / LEARNER_HALF_LIFE_MS)
}

function pruneByRecency<T extends { updatedAt: number }>(
  record: Record<string, T>,
  maxEntries: number,
): Record<string, T> {
  const entries = Object.entries(record)
  if (entries.length <= maxEntries) return record
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
  return Object.fromEntries(entries.slice(0, maxEntries))
}

function bumpHostPair(
  hostPairs: Record<string, HostPairStat>,
  hostA: string,
  hostB: string,
  deltaPos: number,
  deltaNeg: number,
  now: number,
) {
  if (!hostA || !hostB || hostA === hostB) return
  const key = pairHostKey(hostA, hostB)
  const prev = hostPairs[key]
  const factor = prev ? decayFactor(prev.updatedAt, now) : 0
  hostPairs[key] = {
    pos: Math.round(((prev?.pos ?? 0) * factor + deltaPos) * 1000) / 1000,
    neg: Math.round(((prev?.neg ?? 0) * factor + deltaNeg) * 1000) / 1000,
    updatedAt: now,
  }
}

function bumpReject(record: Record<string, RejectStat>, key: string, now: number) {
  if (!key) return
  const prev = record[key]
  record[key] = { count: (prev?.count ?? 0) + 1, updatedAt: now }
}

/**
 * Centered decayed Beta(2, 2) affinity prior in [-0.5, +0.5] for cross-host pairs.
 * Returns 0 for neutral, unknown, or same-host pairs.
 */
export function getHostPairPrior(
  state: TabGroupLearnerState | undefined,
  hostA: string,
  hostB: string,
  now = Date.now(),
): number {
  if (!state || !hostA || !hostB || hostA === hostB) return 0
  const entry = state.hostPairs[pairHostKey(hostA, hostB)]
  if (!entry) return 0
  const factor = decayFactor(entry.updatedAt, now)
  const pos = entry.pos * factor
  const neg = entry.neg * factor
  return (pos + 2) / (pos + neg + 4) - 0.5
}

export function isPersonalHub(state: TabGroupLearnerState | undefined, canonicalKey: string): boolean {
  if (!state || !canonicalKey) return false
  return (state.urlRejects[canonicalKey]?.count ?? 0) >= 2
}

export function getHostRejectPenalty(state: TabGroupLearnerState | undefined, host: string): number {
  if (!state || !host) return 0
  return (state.hostRejects[host]?.count ?? 0) >= 2 ? 0.2 : 0
}

export function getThresholdScale(state: TabGroupLearnerState | undefined): number {
  if (!state) return 1
  return Math.max(0.75, Math.min(1.25, 1 + (state.tau - DEFAULT_TAU) * 1.5))
}

export function getLearnerSummary(state: TabGroupLearnerState | undefined) {
  if (!state) return { hostPairCount: 0, rejectedUrlCount: 0, rejectedHostCount: 0 }
  return {
    hostPairCount: Object.keys(state.hostPairs).length,
    rejectedUrlCount: Object.keys(state.urlRejects).length,
    rejectedHostCount: Object.keys(state.hostRejects).length,
  }
}

export function applyGroupAcceptFeedback(
  state: TabGroupLearnerState,
  keptTabs: readonly LearnerTabRef[],
  removedTabs: readonly LearnerTabRef[],
  now = Date.now(),
): TabGroupLearnerState {
  const next = normalizeLearnerState(state)
  const seenPos = new Set<string>()

  for (let i = 0; i < keptTabs.length; i++) {
    for (let j = i + 1; j < keptTabs.length; j++) {
      const h1 = keptTabs[i].host
      const h2 = keptTabs[j].host
      if (!h1 || !h2 || h1 === h2) continue
      const key = pairHostKey(h1, h2)
      if (seenPos.has(key)) continue
      seenPos.add(key)
      bumpHostPair(next.hostPairs, h1, h2, 1.0, 0, now)
    }
  }

  for (const removed of removedTabs) {
    bumpReject(next.urlRejects, removed.canonicalKey, now)
    bumpReject(next.hostRejects, removed.host, now)
    const seenNeg = new Set<string>()
    for (const kept of keptTabs) {
      if (!kept.host || !removed.host || kept.host === removed.host) continue
      const key = pairHostKey(kept.host, removed.host)
      if (seenNeg.has(key)) continue
      seenNeg.add(key)
      bumpHostPair(next.hostPairs, kept.host, removed.host, 0, 1.5, now)
    }
  }

  const tauDelta = removedTabs.length === 0 ? -0.015 : removedTabs.length * 0.01
  next.tau = clampTau(next.tau + tauDelta)
  next.hostPairs = pruneByRecency(next.hostPairs, MAX_HOST_PAIRS)
  next.urlRejects = pruneByRecency(next.urlRejects, MAX_URL_REJECTS)
  next.hostRejects = pruneByRecency(next.hostRejects, MAX_HOST_REJECTS)
  return next
}

export function applyGroupDismissFeedback(
  state: TabGroupLearnerState,
  tabs: readonly LearnerTabRef[],
  now = Date.now(),
): TabGroupLearnerState {
  const next = normalizeLearnerState(state)
  const seen = new Set<string>()
  for (let i = 0; i < tabs.length; i++) {
    for (let j = i + 1; j < tabs.length; j++) {
      const h1 = tabs[i].host
      const h2 = tabs[j].host
      if (!h1 || !h2 || h1 === h2) continue
      const key = pairHostKey(h1, h2)
      if (seen.has(key)) continue
      seen.add(key)
      bumpHostPair(next.hostPairs, h1, h2, 0, 0.8, now)
    }
  }
  next.tau = clampTau(next.tau + 0.02)
  next.hostPairs = pruneByRecency(next.hostPairs, MAX_HOST_PAIRS)
  return next
}

export function applyNativeGroupFeedback(
  state: TabGroupLearnerState,
  hosts: readonly string[],
  now = Date.now(),
): TabGroupLearnerState {
  const uniqueHosts = [...new Set(hosts.filter(Boolean))]
  if (uniqueHosts.length < 2) return state
  const next = normalizeLearnerState(state)
  for (let i = 0; i < uniqueHosts.length; i++) {
    for (let j = i + 1; j < uniqueHosts.length; j++) {
      bumpHostPair(next.hostPairs, uniqueHosts[i], uniqueHosts[j], 0.6, 0, now)
    }
  }
  next.hostPairs = pruneByRecency(next.hostPairs, MAX_HOST_PAIRS)
  return next
}

function stripGenericTitleWrapper(rawTitle: string): string {
  let cleaned = rawTitle.trim()
  let prev = ''
  while (cleaned !== prev) {
    prev = cleaned
    cleaned = cleaned.replace(LEADING_NOISE_RE, '').trim()
  }
  for (let pass = 0; pass < 2; pass++) {
    const match = cleaned.match(TRAILING_SEP_RE)
    if (!match) break
    const head = match[1].trim()
    const tail = match[2].trim()
    if (head.length < 4 || tail.length > 22 || TAIL_PUNCT_RE.test(tail)) break
    cleaned = head
  }
  return cleaned
}

function extractTitleTokens(title: string): Set<string> {
  const cleaned = stripGenericTitleWrapper(title).toLowerCase()
  const tokens = new Set<string>()
  for (const m of cleaned.matchAll(ASCII_TOKEN_RE)) {
    if (!STOP_WORDS.has(m[0])) tokens.add(m[0])
  }
  for (const m of cleaned.matchAll(CJK_SEQ_RE)) {
    const seq = m[0]
    if (seq.length === 1) {
      tokens.add(seq)
    } else {
      for (let i = 0; i < seq.length - 1; i++) tokens.add(seq.slice(i, i + 2))
    }
  }
  return tokens
}

function extractTicketIds(title: string, url: string): Set<string> {
  const ids = new Set<string>()
  const combined = `${title} ${url}`
  for (const m of combined.matchAll(TICKET_ID_RE)) ids.add(m[1].toUpperCase())
  for (const m of title.matchAll(ISSUE_HASH_RE)) ids.add(m[1])
  return ids
}

export function computeLexicalAffinity(
  a: { title: string; url: string; host: string },
  b: { title: string; url: string; host: string },
): { score: number; hasSharedId: boolean } {
  const idsA = extractTicketIds(a.title, a.url)
  const idsB = extractTicketIds(b.title, b.url)
  for (const id of idsA) {
    if (idsB.has(id)) return { score: 0.45, hasSharedId: true }
  }

  const tokA = extractTitleTokens(a.title)
  const tokB = extractTitleTokens(b.title)
  if (tokA.size < 2 || tokB.size < 2) return { score: 0, hasSharedId: false }

  let overlap = 0
  for (const tok of tokA) {
    if (tokB.has(tok)) overlap++
  }
  const union = tokA.size + tokB.size - overlap
  const jaccard = union > 0 ? overlap / union : 0
  if (jaccard < 0.5) return { score: 0, hasSharedId: false }
  return { score: Math.min(0.45, jaccard * 0.45), hasSharedId: false }
}
