import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  contextPreferencesStorage,
  dismissGroupSuggestion,
  dismissGroupSuggestions,
  dismissRelatedPage,
  getDismissedGroupSet,
  MAX_DISMISSED_GROUPS,
  type ContextPreferences,
} from '@/utils/storage'
import type { ActivityEvent, ActivityPage, ActivitySnapshot, ActivitySource } from './model'
import {
  applyTabGroupSuggestion,
  buildTabGroupSuggestions,
  cleanSuggestedGroupTitle,
  queryWindowTabGroups,
  TAB_GROUP_COLORS,
  undoTabGroupAction,
  type TabGroupInfo,
} from './tab-groups'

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

  segments.forEach((seg, index) => {
    const viewId = `view-${index + 1}`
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
  })

  return { pages: activityPages, events, activeViewId: null, now: snapshotNow, bytes: 0 }
}

function makeGroup(id: number, overrides: Partial<TabGroupInfo> = {}): TabGroupInfo {
  return {
    id,
    windowId: 1,
    title: `Group ${id}`,
    color: 'blue',
    tabCount: 1,
    ...overrides,
  }
}

describe('cleanSuggestedGroupTitle', () => {
  it('strips status icons, draft/wip prefixes, date tokens, and common site suffixes', () => {
    expect(cleanSuggestedGroupTitle('💤 [Draft] 2026/11/28 Auth Design - Google Docs')).toBe('Auth Design')
    expect(cleanSuggestedGroupTitle('🌙 WIP: 2026-11-28 - Metrics · Metabase')).toBe('Metrics')
    expect(cleanSuggestedGroupTitle('🔔 24/11: Sprint Notes – Dropbox Paper')).toBe('Sprint Notes')
    expect(cleanSuggestedGroupTitle('● Draft: PR #42 · GitLab')).toBe('PR #42')
    expect(cleanSuggestedGroupTitle('NextTab › Overview')).toBe('NextTab')
    expect(cleanSuggestedGroupTitle('Team Sync | Slack')).toBe('Team Sync')
    expect(cleanSuggestedGroupTitle('Roadmap | Notion')).toBe('Roadmap')
    expect(cleanSuggestedGroupTitle('Budget - Google 表格')).toBe('Budget')
    expect(cleanSuggestedGroupTitle('Deck - Google Slides')).toBe('Deck')
    expect(cleanSuggestedGroupTitle('nexttab - GitHub')).toBe('nexttab')
    expect(cleanSuggestedGroupTitle('vitest - Google Search')).toBe('vitest')
    expect(cleanSuggestedGroupTitle('标签页分组 - Google 搜索')).toBe('标签页分组')
  })

  it('caps long titles with an ellipsis and falls back cleanly when empty', () => {
    const capped = cleanSuggestedGroupTitle('Very Long Engineering Architecture Specification Document - Google Docs')
    expect(capped.length).toBeLessThanOrEqual(20)
    expect(capped.endsWith('…')).toBe(true)

    expect(cleanSuggestedGroupTitle('💤 [Draft] ', 'docs.example')).toBe('docs.example')
    expect(cleanSuggestedGroupTitle('   ')).toBe('New Group')
  })
})

describe('buildTabGroupSuggestions', () => {
  beforeEach(() => fakeBrowser.reset())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('detects join suggestions via opener, reverse opener, canonicalKey, and behavioral affinity', () => {
    const t = now - 60_000
    const group1 = makeGroup(10, { title: 'PR Review', color: 'blue', tabCount: 2 })
    const group2 = makeGroup(20, { title: 'Docs', color: 'green', tabCount: 1 })
    const emptyGroup = makeGroup(30, { title: 'Empty', color: 'red', tabCount: 0 })

    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://docs.example/spec' },
        { id: 2, url: 'https://notes.example/outline' },
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 15_000, tabId: 4 },
        { pageId: 2, enterAt: t + 16_000, dwellMs: 15_000, tabId: 5 },
        { pageId: 1, enterAt: t + 32_000, dwellMs: 10_000, tabId: 4 },
      ],
    )

    const tabs = [
      makeTab(1, 'https://github.com/org/repo/pull/42', { groupId: 10 }),
      makeTab(2, 'https://ci.example/build/1', { groupId: 10, openerTabId: 11 }), // reverse opener to tab 11
      makeTab(10, 'https://jira.example/ENG-1', { openerTabId: 1 }), // opener points to group 10
      makeTab(11, 'https://dashboard.example/pr', {}), // opened tab 2 in group 10
      makeTab(12, 'https://ci.example/build/1?retry=1#top', {}), // canonicalKey matches tab 2 in group 10
      makeTab(4, 'https://docs.example/spec', { groupId: 20 }),
      makeTab(5, 'https://notes.example/outline'), // behavioral ping-pong with tab 4 in group 20
    ]

    const suggestions = buildTabGroupSuggestions(snapshot, tabs, [group1, group2, emptyGroup], { now })
    expect(suggestions).toHaveLength(2)

    const join10 = suggestions.find(s => s.kind === 'join' && s.targetGroup.id === 10)
    expect(join10).toBeDefined()
    expect(join10?.tabs.map(tab => tab.tabId)).toEqual([10, 11, 12])

    const join20 = suggestions.find(s => s.kind === 'join' && s.targetGroup.id === 20)
    expect(join20).toBeDefined()
    expect(join20?.tabs.map(tab => tab.tabId)).toEqual([5])
  })

  it('requires >= 0.25 best behavioral score or >= 2 related pages in a group for behavioral join', () => {
    const t = now - 60_000
    const group = makeGroup(10)
    // Weak single co-occurrence across a multi-tab episode (< 0.25) should not join.
    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://a.example/1' },
        { id: 2, url: 'https://b.example/2' },
        { id: 3, url: 'https://c.example/3' },
        { id: 4, url: 'https://d.example/4' },
        { id: 5, url: 'https://e.example/5' },
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 5_000 },
        { pageId: 3, enterAt: t + 70_000, dwellMs: 5_000 },
        { pageId: 4, enterAt: t + 140_000, dwellMs: 5_000 },
        { pageId: 5, enterAt: t + 210_000, dwellMs: 5_000 },
        { pageId: 2, enterAt: t + 280_000, dwellMs: 5_000 },
        { pageId: 1, enterAt: t + 400_000, dwellMs: 5_000 },
        { pageId: 2, enterAt: t + 470_000, dwellMs: 5_000 },
      ],
    )
    const tabs = [makeTab(1, 'https://a.example/1', { groupId: 10 }), makeTab(2, 'https://b.example/2')]
    expect(buildTabGroupSuggestions(snapshot, tabs, [group], { now })).toEqual([])
  })

  it('enforces create quality gates, excludes pinned/search/redirect tabs, and picks anchor & unused colors', () => {
    const t = now - 60_000
    const existing = [makeGroup(1, { color: 'blue' }), makeGroup(2, { color: 'purple' })]

    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://github.com/org/repo/pull/7' },
        { id: 2, url: 'https://linear.app/issue/ENG-7' },
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 5_000, tabId: 20 },
        { pageId: 2, enterAt: t + 6_000, dwellMs: 45_000, tabId: 21 },
        { pageId: 1, enterAt: t + 52_000, dwellMs: 5_000, tabId: 20 },
      ],
    )

    const tabs = [
      // Existing group anchor
      makeTab(1, 'https://used.example/', { groupId: 1 }),
      makeTab(2, 'https://used2.example/', { groupId: 2 }),
      // Excluded tabs
      makeTab(10, 'https://pinned.example/', { pinned: true, openerTabId: 20 }),
      makeTab(11, 'https://www.google.com/search?q=nexttab', { openerTabId: 20 }),
      makeTab(12, 'https://auth.example/redirect/callback', { openerTabId: 20 }),
      // 2 same-host tabs with opener -> rejected by quality gate
      makeTab(13, 'https://same.example/one'),
      makeTab(14, 'https://same.example/two', { openerTabId: 13 }),
      // 2 cross-host tabs with strong behavioral link -> accepted, anchored on higher-dwell tab 21
      makeTab(20, 'https://github.com/org/repo/pull/7', { title: 'Fix bug - GitHub' }),
      makeTab(21, 'https://linear.app/issue/ENG-7', { title: '💤 [Draft] ENG-7 Auth Refactor | Notion' }),
      // 3 same-host tabs linked via opener -> accepted
      makeTab(30, 'https://docs.example/root', { title: '2026-11-28 Architecture - Google Docs' }),
      makeTab(31, 'https://docs.example/part1', { openerTabId: 30 }),
      makeTab(32, 'https://docs.example/part2', { openerTabId: 30 }),
    ]

    const suggestions = buildTabGroupSuggestions(snapshot, tabs, existing, { now })
    expect(suggestions).toHaveLength(2)

    const crossHost = suggestions.find(s => s.kind === 'create' && s.tabs.some(tab => tab.tabId === 20))
    expect(crossHost).toMatchObject({
      kind: 'create',
      suggestedTitle: 'ENG-7 Auth Refactor',
    })
    expect(crossHost?.kind === 'create' && crossHost.suggestedColor).not.toBe('blue')
    expect(crossHost?.kind === 'create' && crossHost.suggestedColor).not.toBe('purple')

    const sameHost3 = suggestions.find(s => s.kind === 'create' && s.tabs.some(tab => tab.tabId === 30))
    expect(sameHost3).toMatchObject({
      kind: 'create',
      suggestedTitle: 'Architecture',
    })
    expect(sameHost3?.tabs.map(tab => tab.tabId)).toEqual([30, 31, 32])
    if (crossHost?.kind === 'create' && sameHost3?.kind === 'create') {
      expect(crossHost.suggestedColor).not.toBe(sameHost3.suggestedColor)
      expect(TAB_GROUP_COLORS).toContain(crossHost.suggestedColor)
      expect(TAB_GROUP_COLORS).toContain(sameHost3.suggestedColor)
    }
  })

  it('partitions components larger than 8 tabs into tight sub-clusters', () => {
    const emptySnapshot = makeSnapshot([], [])
    const tabs = Array.from({ length: 10 }, (_, idx) =>
      makeTab(idx + 1, `https://host-${idx + 1}.example/page`, idx === 0 ? {} : { openerTabId: 1 }),
    )

    const suggestions = buildTabGroupSuggestions(emptySnapshot, tabs, [], { now })
    expect(suggestions.length).toBeGreaterThanOrEqual(1)
    for (const suggestion of suggestions) {
      expect(suggestion.tabs.length).toBeLessThanOrEqual(8)
    }
  })

  it('filters dismissed fingerprints, re-emerges when a new tab joins, and enforces LRU cap', async () => {
    const emptySnapshot = makeSnapshot([], [])
    const initialTabs = [
      makeTab(1, 'https://github.com/a/b'),
      makeTab(2, 'https://docs.example/spec', { openerTabId: 1 }),
    ]

    const first = buildTabGroupSuggestions(emptySnapshot, initialTabs, [], { now })
    expect(first).toHaveLength(1)
    const fp = first[0].fingerprint

    await dismissRelatedPage('https://anchor.example', 'https://cand.example', 500)
    await dismissGroupSuggestion(fp, 1000)

    const prefs = await contextPreferencesStorage.getValue()
    // Dismissing group suggestions must not clobber dismissedRelations.
    expect(prefs.dismissedRelations).toHaveLength(1)
    expect(getDismissedGroupSet(prefs).has(fp)).toBe(true)

    const afterDismiss = buildTabGroupSuggestions(emptySnapshot, initialTabs, [], {
      now,
      dismissedFingerprints: getDismissedGroupSet(prefs),
    })
    expect(afterDismiss).toEqual([])

    // Adding a third tab changes the fingerprint so the suggestion re-emerges.
    const expandedTabs = [...initialTabs, makeTab(3, 'https://ci.example/job/9', { openerTabId: 1 })]
    const reemerged = buildTabGroupSuggestions(emptySnapshot, expandedTabs, [], {
      now,
      dismissedFingerprints: getDismissedGroupSet(prefs),
    })
    expect(reemerged).toHaveLength(1)
    expect(reemerged[0].fingerprint).not.toBe(fp)

    // Verify LRU cap at MAX_DISMISSED_GROUPS (100) and backward compatibility for legacy objects.
    expect(getDismissedGroupSet({ dismissedRelations: [] } as ContextPreferences).size).toBe(0)
    await dismissGroupSuggestions(
      Array.from({ length: MAX_DISMISSED_GROUPS + 10 }, (_, i) => `create:fp-${i}`),
      2000,
    )
    const capped = await contextPreferencesStorage.getValue()
    expect(capped.dismissedGroupFingerprints).toHaveLength(MAX_DISMISSED_GROUPS)
  })
})

describe('native chrome.tabGroups helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('degrades gracefully when chrome.tabGroups is missing', async () => {
    vi.stubGlobal('chrome', {
      tabs: {
        get: vi.fn(async (id: number) => makeTab(id, `https://site-${id}.example/`)),
        group: vi.fn(async () => 42),
      },
    })

    expect(await queryWindowTabGroups(1, [makeTab(1, 'https://a.example/')])).toEqual([])

    const result = await applyTabGroupSuggestion(
      {
        id: 'create:a|b',
        kind: 'create',
        fingerprint: 'create:a|b',
        windowId: 1,
        suggestedTitle: 'Project',
        suggestedColor: 'purple',
        tabs: [
          {
            tabId: 1,
            windowId: 1,
            url: 'https://a.example/',
            canonicalKey: 'https://a.example/',
            title: 'A',
            host: 'a.example',
          },
          {
            tabId: 2,
            windowId: 1,
            url: 'https://b.example/',
            canonicalKey: 'https://b.example/',
            title: 'B',
            host: 'b.example',
          },
        ],
        score: 3,
      },
      [1, 2],
    )
    expect(result).toEqual({ groupId: 42, groupedTabIds: [1, 2] })

    await expect(undoTabGroupAction([1, 2])).resolves.toBeUndefined()
  })

  it('queries window groups, creates/joins with live revalidation, and ungroups on undo', async () => {
    const tabMap = new Map<number, chrome.tabs.Tab>([
      [1, makeTab(1, 'https://a.example/')],
      [2, makeTab(2, 'https://b.example/')],
      [3, makeTab(3, 'https://c.example/', { groupId: 99 })],
      [4, makeTab(4, 'https://d.example/', { windowId: 2 })],
    ])

    const groupFn = vi.fn(async ({ groupId }: chrome.tabs.GroupOptions) => groupId ?? 77)
    const ungroupFn = vi.fn(async () => {})
    const updateGroupFn = vi.fn(async () => ({ id: 77 }))
    const queryGroupsFn = vi.fn(async () => [
      { id: 99, windowId: 1, title: 'Existing', color: 'cyan', collapsed: false },
    ])
    const getGroupFn = vi.fn(async (id: number) => {
      if (id !== 99) throw new Error('missing')
      return { id: 99, windowId: 1, title: 'Existing', color: 'cyan', collapsed: false }
    })

    vi.stubGlobal('chrome', {
      tabs: {
        get: vi.fn(async (id: number) => {
          const tab = tabMap.get(id)
          if (!tab) throw new Error('Tab closed')
          return tab
        }),
        group: groupFn,
        ungroup: ungroupFn,
      },
      tabGroups: {
        query: queryGroupsFn,
        update: updateGroupFn,
        get: getGroupFn,
      },
    })

    const groups = await queryWindowTabGroups(1, [...tabMap.values()])
    expect(groups).toEqual([{ id: 99, windowId: 1, title: 'Existing', color: 'cyan', tabCount: 1 }])

    const created = await applyTabGroupSuggestion(
      {
        id: 'create:a|b',
        kind: 'create',
        fingerprint: 'create:a|b',
        windowId: 1,
        suggestedTitle: 'Initial',
        suggestedColor: 'blue',
        tabs: [],
        score: 3,
      },
      [1, 2, 3, 4, 999], // 3 is already grouped, 4 is in window 2, 999 is closed
      { title: 'Renamed', color: 'green' },
    )
    expect(created).toEqual({ groupId: 77, groupedTabIds: [1, 2] })
    expect(groupFn).toHaveBeenCalledWith({ tabIds: [1, 2], createProperties: { windowId: 1 } })
    expect(updateGroupFn).toHaveBeenCalledWith(77, { title: 'Renamed', color: 'green' })

    const joined = await applyTabGroupSuggestion(
      {
        id: 'join:99:a',
        kind: 'join',
        fingerprint: 'join:99:a',
        windowId: 1,
        targetGroup: groups[0],
        tabs: [],
        score: 3,
      },
      [1, 4],
    )
    expect(joined).toEqual({ groupId: 99, groupedTabIds: [1] })
    expect(groupFn).toHaveBeenLastCalledWith({ tabIds: [1], groupId: 99 })

    // Mark tab 1 as grouped and undo [1, 2, 999] -> only tab 1 (grouped) and not tab 2 (ungrouped) or 999 (closed)
    tabMap.set(1, makeTab(1, 'https://a.example/', { groupId: 99 }))
    await undoTabGroupAction([1, 2, 999])
    expect(ungroupFn).toHaveBeenCalledWith([1])
  })
})
