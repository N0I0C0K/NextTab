import { beforeEach, describe, expect, it } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  clearDismissedForAnchor,
  contextPreferencesStorage,
  dismissRelatedPage,
  getDismissedSet,
  MAX_DISMISSED_RELATIONS,
} from '@/utils/storage'
import { discoverTaskClusters, getRecentSwitchPages, getRelatedPages } from './context'
import type { ActivityEvent, ActivityPage, ActivitySnapshot, ActivitySource } from './model'

const now = new Date(2026, 10, 28, 12, 0, 0).getTime()

function makeTab(id: number, url: string, overrides: Partial<chrome.tabs.Tab> = {}): chrome.tabs.Tab {
  return {
    id,
    windowId: 1,
    url,
    title: url,
    active: false,
    incognito: false,
    index: id,
    pinned: false,
    highlighted: false,
    selected: false,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
    ...overrides,
  }
}

type SegmentInput = {
  pageId: number
  enterAt: number
  dwellMs: number
  source?: ActivitySource
  tabId?: number
  windowId?: number
  openerTabId?: number
  groupId?: number
  open?: boolean
}

function makeSnapshot(
  pages: Array<{ id: number; url: string; title?: string; key?: string }>,
  segments: SegmentInput[],
  snapshotNow = now,
): ActivitySnapshot {
  const activityPages: ActivityPage[] = pages.map(p => ({
    id: p.id,
    key: p.key ?? p.url,
    url: p.url,
    title: p.title ?? p.url,
  }))
  const events: ActivityEvent[] = []
  let nextEventId = 1
  let activeViewId: string | null = null

  segments.forEach((seg, index) => {
    const viewId = `view-${index + 1}`
    if (seg.open) activeViewId = viewId
    events.push({
      id: nextEventId++,
      viewId,
      pageId: seg.pageId,
      type: 'enter',
      at: seg.enterAt,
      source: seg.source ?? 'tab',
      ...(seg.tabId !== undefined ? { tabId: seg.tabId } : {}),
      ...(seg.windowId !== undefined ? { windowId: seg.windowId } : {}),
      ...(seg.openerTabId !== undefined ? { openerTabId: seg.openerTabId } : {}),
      ...(seg.groupId !== undefined ? { groupId: seg.groupId } : {}),
    })
    if (!seg.open) {
      events.push({
        id: nextEventId++,
        viewId,
        pageId: seg.pageId,
        type: 'leave',
        at: seg.enterAt + seg.dwellMs,
        source: seg.source ?? 'tab',
        ...(seg.tabId !== undefined ? { tabId: seg.tabId } : {}),
        ...(seg.windowId !== undefined ? { windowId: seg.windowId } : {}),
      })
    }
  })

  return { pages: activityPages, events, activeViewId, now: snapshotNow, bytes: 0 }
}

describe('behavior context engine', () => {
  beforeEach(() => fakeBrowser.reset())

  it('ranks cross-site related pages by direct switches, ping-pong boost, and resolves open vs closed companions', () => {
    const anchorUrl = 'https://github.com/org/repo/pull/42/files'
    const pingPongClosed = 'https://jira.example/browse/ENG-101'
    const directOpen = 'https://docs.example/spec'
    const navOnly = 'https://ci.example/build/99'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: anchorUrl, title: 'PR #42', key: 'https://github.com/org/repo/pull/42' },
        { id: 2, url: pingPongClosed, title: 'ENG-101' },
        { id: 3, url: directOpen, title: 'Design Spec' },
        { id: 4, url: navOnly, title: 'CI Build' },
      ],
      [
        // Ping-pong: PR <-> ENG-101
        { pageId: 1, enterAt: now - 800_000, dwellMs: 20_000, source: 'tab', tabId: 1 },
        { pageId: 2, enterAt: now - 779_000, dwellMs: 15_000, source: 'tab', tabId: 2 },
        { pageId: 1, enterAt: now - 763_000, dwellMs: 20_000, source: 'tab', tabId: 1 },
        // Pure navigation -> navigation transition
        { pageId: 4, enterAt: now - 742_000, dwellMs: 10_000, source: 'navigation', tabId: 1 },
        // Direct tab switch to open spec (after > 5 min gap so no ping-pong with PR)
        { pageId: 1, enterAt: now - 100_000, dwellMs: 20_000, source: 'tab', tabId: 1 },
        { pageId: 3, enterAt: now - 79_000, dwellMs: 25_000, source: 'tab', tabId: 3 },
      ],
    )

    const openTabs = [
      makeTab(1, anchorUrl, { active: true }),
      makeTab(3, `${directOpen}?edit=1`, {
        title: 'Live Spec Tab',
        windowId: 2,
        favIconUrl: 'https://docs.example/favicon.ico',
      }),
    ]

    const related = getRelatedPages(snapshot, { url: anchorUrl, tabId: 1 }, openTabs)
    expect(related.map(r => r.canonicalKey)).toEqual([pingPongClosed, directOpen, navOnly])
    expect(related[0]).toMatchObject({
      canonicalKey: pingPongClosed,
      isOpen: false,
      reason: 'ping-pong',
      lastVisitTime: now - 764_000,
    })
    expect(related[1]).toMatchObject({
      canonicalKey: directOpen,
      isOpen: true,
      tabId: 3,
      windowId: 2,
      iconUrl: 'https://docs.example/favicon.ico',
      title: 'Live Spec Tab',
      reason: 'direct-switch',
    })
    expect(related[2].score).toBeLessThan(related[1].score)
  })

  it('suppresses /search hubs, /redirect/ paths, and instant-bounce interstitials from gluing unrelated tasks', () => {
    const taskA1 = 'https://docs.example/task-a'
    const taskA2 = 'https://code.example/task-a'
    const taskB1 = 'https://docs.example/task-b'
    const searchHub = 'https://portal.example/search?q=task'
    const redirectPage = 'https://sso.example/redirect/callback?code=123'
    const bouncePage = 'https://auth.example/handoff'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: taskA1, title: 'Task A Doc' },
        { id: 2, url: taskA2, title: 'Task A Code' },
        { id: 3, url: taskB1, title: 'Task B Doc' },
        { id: 4, url: searchHub, title: 'Search' },
        { id: 5, url: redirectPage, title: 'Redirecting...' },
        { id: 6, url: bouncePage, title: 'SSO Bounce' },
      ],
      [
        // Genuine Task A pair
        { pageId: 1, enterAt: now - 900_000, dwellMs: 30_000 },
        { pageId: 2, enterAt: now - 869_000, dwellMs: 30_000 },
        // Task A -> /search -> Task B (must NOT glue Task A and Task B)
        { pageId: 1, enterAt: now - 600_000, dwellMs: 20_000 },
        { pageId: 4, enterAt: now - 579_000, dwellMs: 5_000 },
        { pageId: 3, enterAt: now - 573_000, dwellMs: 20_000 },
        // Task A -> /redirect/ -> Task B
        { pageId: 1, enterAt: now - 400_000, dwellMs: 15_000 },
        { pageId: 5, enterAt: now - 384_500, dwellMs: 400 },
        { pageId: 3, enterAt: now - 384_000, dwellMs: 20_000 },
        // 5 instant bounces (< 1500ms avg)
        { pageId: 6, enterAt: now - 200_000, dwellMs: 500 },
        { pageId: 6, enterAt: now - 190_000, dwellMs: 500 },
        { pageId: 6, enterAt: now - 180_000, dwellMs: 500 },
        { pageId: 6, enterAt: now - 170_000, dwellMs: 500 },
        { pageId: 1, enterAt: now - 165_000, dwellMs: 10_000 },
        { pageId: 6, enterAt: now - 154_500, dwellMs: 500 },
      ],
    )

    const related = getRelatedPages(snapshot, { url: taskA1 }, [])
    expect(related.map(r => r.canonicalKey)).toEqual([taskA2])
  })

  it('gates out pure single-episode background overlap without direct transitions, while allowing multi-episode co-occurrence', () => {
    const anchor = 'https://site.example/anchor'
    const singleOverlap = 'https://site.example/single-overlap'
    const multiOverlap = 'https://site.example/multi-overlap'
    const spacer = 'https://site.example/spacer'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: anchor },
        { id: 2, url: singleOverlap },
        { id: 3, url: multiOverlap },
        { id: 4, url: spacer },
      ],
      [
        // Episode 1: anchor -> spacer -> singleOverlap -> multiOverlap (no direct transition to anchor for either)
        { pageId: 1, enterAt: now - 1_200_000, dwellMs: 40_000 },
        { pageId: 4, enterAt: now - 1_159_000, dwellMs: 40_000 },
        { pageId: 2, enterAt: now - 1_118_000, dwellMs: 40_000 },
        { pageId: 3, enterAt: now - 1_077_000, dwellMs: 40_000 },
        // Episode 2 (> 5 min later): anchor -> spacer -> multiOverlap
        { pageId: 1, enterAt: now - 300_000, dwellMs: 40_000 },
        { pageId: 4, enterAt: now - 259_000, dwellMs: 40_000 },
        { pageId: 3, enterAt: now - 218_000, dwellMs: 40_000 },
      ],
    )

    const related = getRelatedPages(snapshot, { url: anchor }, [])
    const keys = related.map(r => r.canonicalKey)
    expect(keys).not.toContain(singleOverlap)
    expect(keys).toContain(multiOverlap)
    expect(related.find(r => r.canonicalKey === multiOverlap)?.reason).toBe('co-occurrence')
  })

  it('separates multi-tab SPAs by tabId and re-canonicalizes legacy Dropbox/GitLab/SPA keys', () => {
    const spaUrl = 'https://app.example/#/workspace/'
    const task1Page = 'https://www.dropbox.com/scl/fi/doc1/Draft.paper'
    const task1PageRenamed = 'https://www.dropbox.com/scl/fi/doc1/Draft-20261128.paper'
    const task2Page = 'https://gitlab.example/org/app/-/merge_requests/7/diffs'

    const snapshot = makeSnapshot(
      [
        // Legacy un-normalized keys simulating pre-upgrade stored rows
        { id: 1, url: spaUrl, key: 'https://app.example/' },
        { id: 2, url: task1Page, key: task1Page },
        { id: 3, url: task1PageRenamed, key: task1PageRenamed },
        { id: 4, url: task2Page, key: task2Page },
      ],
      [
        // Tab 10 works with Dropbox Doc
        { pageId: 1, enterAt: now - 400_000, dwellMs: 20_000, tabId: 10 },
        { pageId: 2, enterAt: now - 379_000, dwellMs: 20_000, tabId: 11 },
        { pageId: 1, enterAt: now - 358_000, dwellMs: 20_000, tabId: 10 },
        { pageId: 3, enterAt: now - 337_000, dwellMs: 20_000, tabId: 11 },
        // Tab 20 (same SPA URL!) works with GitLab MR
        { pageId: 1, enterAt: now - 100_000, dwellMs: 20_000, tabId: 20 },
        { pageId: 4, enterAt: now - 79_000, dwellMs: 20_000, tabId: 21 },
      ],
    )

    const openTabs = [makeTab(10, spaUrl), makeTab(20, spaUrl)]
    const relatedForTab10 = getRelatedPages(snapshot, { url: spaUrl, tabId: 10 }, openTabs)
    expect(relatedForTab10.map(r => r.canonicalKey)).toEqual(['https://www.dropbox.com/scl/fi/doc1'])

    const relatedForTab20 = getRelatedPages(snapshot, { url: spaUrl, tabId: 20 }, openTabs)
    expect(relatedForTab20.map(r => r.canonicalKey)).toEqual(['https://gitlab.example/org/app/-/merge_requests/7'])
  })

  it('applies openerTabId (+3.0) and groupId (+3.5) boosts from openTabs and event metadata', () => {
    const anchorUrl = 'https://site.example/parent'
    const childUrl = 'https://site.example/child'
    const groupedUrl = 'https://site.example/grouped'
    const ungroupedOther = 'https://site.example/ungrouped'
    const closedChildUrl = 'https://site.example/closed-child'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: anchorUrl },
        { id: 2, url: closedChildUrl, title: 'Closed Child' },
      ],
      [
        { pageId: 1, enterAt: now - 600_000, dwellMs: 20_000, tabId: 10, groupId: 5 },
        { pageId: 2, enterAt: now - 99_000, dwellMs: 10_000, tabId: 15, openerTabId: 10 },
      ],
    )

    const openTabs = [
      makeTab(10, anchorUrl, { groupId: 5 }),
      makeTab(11, childUrl, { openerTabId: 10, groupId: -1 }),
      makeTab(12, groupedUrl, { groupId: 5 }),
      makeTab(13, ungroupedOther, { groupId: -1 }),
    ]

    const related = getRelatedPages(snapshot, { url: anchorUrl, tabId: 10, groupId: 5 }, openTabs)
    expect(related.map(r => ({ key: r.canonicalKey, reason: r.reason, isOpen: r.isOpen }))).toEqual([
      { key: groupedUrl, reason: 'group', isOpen: true },
      { key: childUrl, reason: 'opener', isOpen: true },
      { key: closedChildUrl, reason: 'opener', isOpen: false },
    ])
    expect(related[0].score).toBeGreaterThanOrEqual(3.5)
    expect(related[1].score).toBeGreaterThanOrEqual(3.0)
  })

  it('filters dismissed relations and persists LRU dismissals capped at 200 entries', async () => {
    const anchor = 'https://site.example/anchor'
    const candA = 'https://site.example/a'
    const candB = 'https://site.example/b'

    for (let i = 0; i < MAX_DISMISSED_RELATIONS + 5; i++) {
      await dismissRelatedPage(`https://site.example/other-${i}`, candA, 1000 + i)
    }
    let prefs = await contextPreferencesStorage.getValue()
    expect(prefs.dismissedRelations).toHaveLength(MAX_DISMISSED_RELATIONS)
    // Oldest entries (at 1000..1004) were evicted
    expect(prefs.dismissedRelations.some(r => r.at < 1005)).toBe(false)

    await dismissRelatedPage(anchor, candA, 9999)
    prefs = await contextPreferencesStorage.getValue()
    const dismissed = getDismissedSet(prefs, anchor)
    expect(dismissed.has(candA)).toBe(true)

    const snapshot = makeSnapshot(
      [
        { id: 1, url: anchor },
        { id: 2, url: candA },
        { id: 3, url: candB },
      ],
      [
        { pageId: 1, enterAt: now - 60_000, dwellMs: 10_000 },
        { pageId: 2, enterAt: now - 49_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: now - 38_000, dwellMs: 10_000 },
        { pageId: 3, enterAt: now - 27_000, dwellMs: 10_000 },
      ],
    )
    const filtered = getRelatedPages(snapshot, { url: anchor }, [], { dismissedKeys: dismissed })
    expect(filtered.map(r => r.canonicalKey)).toEqual([candB])

    await clearDismissedForAnchor(anchor)
    prefs = await contextPreferencesStorage.getValue()
    expect(getDismissedSet(prefs, anchor).size).toBe(0)
  })

  it('builds Smart MRU switch list in reverse chronological order and de-prioritizes sub-second blips', () => {
    const currentUrl = 'https://site.example/current'
    const openOther = 'https://site.example/open-other'
    const realClosed = 'https://site.example/real-closed'
    const blipClosed = 'https://site.example/blip-closed'
    const redirectUrl = 'https://sso.example/redirect/login'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: currentUrl, title: 'Current' },
        { id: 2, url: openOther, title: 'Open Old Title' },
        { id: 3, url: realClosed, title: 'Real Closed' },
        { id: 4, url: blipClosed, title: 'Quick Blip' },
        { id: 5, url: redirectUrl, title: 'Redirect' },
      ],
      [
        { pageId: 2, enterAt: now - 300_000, dwellMs: 25_000, tabId: 2 },
        { pageId: 3, enterAt: now - 200_000, dwellMs: 15_000, tabId: 3 },
        // Duplicate visit to openOther
        { pageId: 2, enterAt: now - 100_000, dwellMs: 5_000, tabId: 2 },
        // Redirect interstitial (must be skipped)
        { pageId: 5, enterAt: now - 60_000, dwellMs: 400, tabId: 4 },
        // Sub-second closed pass-through blip (more recent than realClosed, should be de-prioritized below primary stays)
        { pageId: 4, enterAt: now - 30_000, dwellMs: 400, tabId: 5 },
        // Current active view (must be skipped)
        { pageId: 1, enterAt: now - 10_000, dwellMs: 0, tabId: 1, open: true },
      ],
    )

    const currentTab = makeTab(1, currentUrl, { active: true })
    const openTabs = [
      currentTab,
      makeTab(2, `${openOther}?view=latest`, { title: 'Open Live Title', favIconUrl: 'https://site.example/icon.png' }),
    ]

    const mru = getRecentSwitchPages(snapshot, currentTab, openTabs)
    expect(mru.map(item => item.canonicalKey)).toEqual([openOther, realClosed, blipClosed])
    expect(mru[0]).toMatchObject({
      isOpen: true,
      tabId: 2,
      title: 'Open Live Title',
      iconUrl: 'https://site.example/icon.png',
    })
    expect(mru[1]).toMatchObject({ isOpen: false, canonicalKey: realClosed })
    expect(mru[2]).toMatchObject({ isOpen: false, canonicalKey: blipClosed, dwellMs: 400 })
  })

  it('enforces incognito isolation (empty snapshot + matching incognito openTabs only)', () => {
    const incognitoAnchor = makeTab(99, 'https://private.example/doc', { incognito: true, groupId: 3 })
    const regularTab = makeTab(1, 'https://work.example/secret', { incognito: false, groupId: 3 })
    const incognitoCompanion = makeTab(100, 'https://private.example/ref', { incognito: true, groupId: 3 })

    const emptySnapshot: ActivitySnapshot = { pages: [], events: [], activeViewId: null, now, bytes: 0 }
    const related = getRelatedPages(
      emptySnapshot,
      { url: incognitoAnchor.url, tabId: incognitoAnchor.id, groupId: incognitoAnchor.groupId },
      [incognitoAnchor, regularTab, incognitoCompanion],
    )
    expect(related.map(r => r.canonicalKey)).toEqual(['https://private.example/ref'])
    expect(
      getRecentSwitchPages(emptySnapshot, incognitoAnchor, [incognitoAnchor, regularTab, incognitoCompanion]),
    ).toEqual([])
  })

  it('discovers task clusters without gluing tasks across /search', () => {
    const a1 = 'https://github.com/org/repo/pull/1'
    const a2 = 'https://docs.example/adr-1'
    const b1 = 'https://gitlab.example/app/ui/-/issues/5'
    const b2 = 'https://figma.example/file/abc'
    const search = 'https://google.com/search?q=something'

    const snapshot = makeSnapshot(
      [
        { id: 1, url: a1 },
        { id: 2, url: a2 },
        { id: 3, url: b1 },
        { id: 4, url: b2 },
        { id: 5, url: search },
      ],
      [
        // Task A
        { pageId: 1, enterAt: now - 900_000, dwellMs: 45_000 },
        { pageId: 2, enterAt: now - 854_000, dwellMs: 60_000 },
        { pageId: 1, enterAt: now - 793_000, dwellMs: 30_000 },
        // Search hub separating tasks
        { pageId: 5, enterAt: now - 760_000, dwellMs: 5_000 },
        // Task B
        { pageId: 3, enterAt: now - 754_000, dwellMs: 50_000 },
        { pageId: 4, enterAt: now - 703_000, dwellMs: 40_000 },
        { pageId: 3, enterAt: now - 662_000, dwellMs: 25_000 },
      ],
    )

    const openTabs = [makeTab(1, a1), makeTab(3, b1)]
    const clusters = discoverTaskClusters(snapshot, openTabs)
    expect(clusters).toHaveLength(2)

    const clusterKeys = clusters.map(c => c.pages.map(p => p.canonicalKey).sort())
    expect(clusterKeys).toContainEqual([a2, a1].sort())
    expect(clusterKeys).toContainEqual([b2, b1].sort())
    for (const cluster of clusters) {
      expect(cluster.openCount).toBe(1)
      expect(cluster.closedCount).toBe(1)
      expect(cluster.domainCount).toBe(2)
      expect(cluster.totalDwellMs).toBeGreaterThan(0)
    }
  })

  it('processes 10,000 events quickly', () => {
    const pages = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      url: `https://site-${i % 10}.example/page/${i}`,
      title: `Page ${i}`,
    }))
    const segments: SegmentInput[] = Array.from({ length: 5_000 }, (_, i) => ({
      pageId: (i % 50) + 1,
      enterAt: now - (5_000 - i) * 5_000,
      dwellMs: 4_000,
      tabId: (i % 5) + 1,
    }))
    const snapshot = makeSnapshot(pages, segments)
    expect(snapshot.events).toHaveLength(10_000)

    const openTabs = pages.slice(0, 5).map((p, i) => makeTab(i + 1, p.url))
    const start = performance.now()
    const related = getRelatedPages(snapshot, { url: pages[0].url, tabId: 1 }, openTabs)
    const relatedMs = performance.now() - start
    const mruStart = performance.now()
    const mru = getRecentSwitchPages(snapshot, openTabs[0], openTabs)
    const mruMs = performance.now() - mruStart

    expect(related.length).toBeGreaterThan(0)
    expect(mru.length).toBeGreaterThan(0)
    expect(relatedMs).toBeLessThan(100)
    expect(mruMs).toBeLessThan(100)
  })
})
