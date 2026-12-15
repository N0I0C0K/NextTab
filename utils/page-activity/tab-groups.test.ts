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
import { applyGroupAcceptFeedback, createEmptyLearnerState } from './tab-group-learner'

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
  it('strips status icons, unread counts, draft/wip prefixes, date tokens, and generic trailing suffixes', () => {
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

  it('handles site-agnostic suffixes, host tokens, compound titles, and multi-segment breadcrumbs', () => {
    expect(cleanSuggestedGroupTitle('Auth Design - TotallyUnknownPlatform')).toBe('Auth Design')
    expect(cleanSuggestedGroupTitle('Quarterly Plan - Very Long Internal Workspace Portal', 'acme-corp.internal')).toBe(
      'Quarterly Plan',
    )
    expect(cleanSuggestedGroupTitle('(4) 后端 RFC | 鞋服包配定价分流模块重构 | Notion', 'notion.so')).toBe(
      '后端 RFC | 鞋服包配定价分流模块…',
    )
    expect(cleanSuggestedGroupTitle('PR (!123) · 合并请求 · org / repo · GitLab', 'gitlab.example')).toBe(
      'PR (!123) · 合并请求',
    )
    expect(cleanSuggestedGroupTitle('NextTab › Overview · GitHub', 'github.com')).toBe('NextTab')
    // Preserves short heads (< 4 chars) and sentence-like tails with punctuation
    expect(cleanSuggestedGroupTitle('AI - Tool')).toBe('AI - Tool')
    expect(cleanSuggestedGroupTitle('Sync Notes - Should we ship this today?')).toBe('Sync Notes - Should…')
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

  it('requires >= 0.35 bidirectional or ping-pong behavioral affinity for behavioral join', () => {
    const t = now - 60_000
    const group = makeGroup(10)
    // Weak gaps (> 45s) without ping-pong or bidirectional direct switches should not join.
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

  it('caps dense core clusters at MAX_CLUSTER_SIZE (6) tabs', () => {
    const emptySnapshot = makeSnapshot([], [])
    const tabs = Array.from({ length: 10 }, (_, idx) =>
      makeTab(idx + 1, `https://host-${idx + 1}.example/page`, idx === 0 ? {} : { openerTabId: 1 }),
    )

    const suggestions = buildTabGroupSuggestions(emptySnapshot, tabs, [], { now })
    expect(suggestions.length).toBeGreaterThanOrEqual(1)
    for (const suggestion of suggestions) {
      expect(suggestion.tabs.length).toBeLessThanOrEqual(6)
    }
  })

  it('rejects 1-way task switches and prevents BFS chaining across distinct tasks', () => {
    const t = now - 300_000
    // Task A: pages 1 <-> 2 (ping-pong)
    // Task B: pages 3 <-> 4 (ping-pong)
    // Weak/1-way bridge: page 2 -> page 3 (only 1-way, never 3 -> 2)
    // Plus 1-way isolated pair: page 5 -> page 6
    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://linear.example/issue/A1' },
        { id: 2, url: 'https://github.example/org/a/pull/1' },
        { id: 3, url: 'https://paper.example/doc/b1' },
        { id: 4, url: 'https://metabase.example/question/b2' },
        { id: 5, url: 'https://docs.example/one-way-a' },
        { id: 6, url: 'https://ci.example/one-way-b' },
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 10_000 },
        { pageId: 2, enterAt: t + 11_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 22_000, dwellMs: 10_000 },
        // 1-way task switch from 2 to 3 (no 3 -> 2)
        { pageId: 3, enterAt: t + 33_000, dwellMs: 10_000 },
        { pageId: 4, enterAt: t + 44_000, dwellMs: 10_000 },
        { pageId: 3, enterAt: t + 55_000, dwellMs: 10_000 },
        // Standalone 1-way transition 5 -> 6 (with 70s gap before/after)
        { pageId: 5, enterAt: t + 130_000, dwellMs: 10_000 },
        { pageId: 6, enterAt: t + 141_000, dwellMs: 10_000 },
      ],
    )

    const tabs = [
      makeTab(1, 'https://linear.example/issue/A1'),
      makeTab(2, 'https://github.example/org/a/pull/1'),
      makeTab(3, 'https://paper.example/doc/b1'),
      makeTab(4, 'https://metabase.example/question/b2'),
      makeTab(5, 'https://docs.example/one-way-a'),
      makeTab(6, 'https://ci.example/one-way-b'),
    ]

    const suggestions = buildTabGroupSuggestions(snapshot, tabs, [], { now })
    expect(suggestions).toHaveLength(2)
    const tabSets = suggestions.map(s => s.tabs.map(tab => tab.tabId))
    expect(tabSets).toContainEqual([1, 2])
    expect(tabSets).toContainEqual([3, 4])

    // 1-way transition to an existing group member must not trigger a join suggestion either
    const group = makeGroup(10)
    const oneWayJoin = buildTabGroupSuggestions(
      snapshot,
      [makeTab(5, 'https://docs.example/one-way-a', { groupId: 10 }), makeTab(6, 'https://ci.example/one-way-b')],
      [group],
      { now },
    )
    expect(oneWayJoin).toEqual([])
  })

  it('prevents behavioral BFS chaining when a candidate only touches a single member with low average affinity', () => {
    const t = now - 300_000
    // A <-> B has high weight (3 ping-pongs). B <-> C has 1 bidirectional switch (no A <-> C).
    // Even though ceil(2 * 0.5) = 1, avg(C, [A, B]) = (0 + aff(B, C)) / 2 < 0.35 so C is excluded.
    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://a.example/task-a' },
        { id: 2, url: 'https://b.example/shared-doc' },
        { id: 3, url: 'https://c.example/task-c' },
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 15_000 },
        { pageId: 2, enterAt: t + 16_000, dwellMs: 15_000 },
        { pageId: 1, enterAt: t + 32_000, dwellMs: 15_000 },
        { pageId: 2, enterAt: t + 48_000, dwellMs: 15_000 },
        { pageId: 1, enterAt: t + 64_000, dwellMs: 15_000 },
        // Separate session (> 5 min later): 1-time bidirectional switch B <-> C
        { pageId: 2, enterAt: t + 500_000, dwellMs: 10_000 },
        { pageId: 3, enterAt: t + 511_000, dwellMs: 10_000 },
        { pageId: 2, enterAt: t + 1_000_000, dwellMs: 10_000 },
      ],
    )

    const tabs = [
      makeTab(1, 'https://a.example/task-a'),
      makeTab(2, 'https://b.example/shared-doc'),
      makeTab(3, 'https://c.example/task-c'),
    ]

    const suggestions = buildTabGroupSuggestions(snapshot, tabs, [], { now })
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0].tabs.map(tab => tab.tabId)).toEqual([1, 2])
  })

  it('isolates static hubs and blocks them from bridging behavior or openerTabId fan-out', () => {
    const t = now - 300_000
    const existingGroup = makeGroup(50, { title: 'Existing Group' })

    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://paper.dropbox.com/library/all', title: 'Library' },
        { id: 2, url: 'https://linear.app/org/cycle/active', title: 'Active Cycle' },
        { id: 3, url: 'https://gitlab.example/org/repo/-/merge_requests', title: 'MRs' },
        { id: 4, url: 'https://docs.example/task-one', title: 'Task One' },
        { id: 5, url: 'https://ci.example/task-two', title: 'Task Two' },
        { id: 6, url: 'https://bounce.example/sso', title: 'SSO Bounce' },
      ],
      [
        // Behavioral bridging through static hub /library must not link task-one and task-two
        { pageId: 4, enterAt: t, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 11_000, dwellMs: 10_000 },
        { pageId: 5, enterAt: t + 22_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 33_000, dwellMs: 10_000 },
        { pageId: 4, enterAt: t + 44_000, dwellMs: 10_000 },
        // Instant-bounce interstitial (5 enters, avg dwell 400ms < 1500ms)
        { pageId: 6, enterAt: t + 100_000, dwellMs: 400 },
        { pageId: 6, enterAt: t + 102_000, dwellMs: 400 },
        { pageId: 6, enterAt: t + 104_000, dwellMs: 400 },
        { pageId: 6, enterAt: t + 106_000, dwellMs: 400 },
        { pageId: 6, enterAt: t + 108_000, dwellMs: 400 },
      ],
    )

    const tabs = [
      // Hub inside existing group cannot pull ungrouped tabs via openerTabId
      makeTab(100, 'https://linear.app/org/cycle/active', { groupId: 50 }),
      makeTab(101, 'https://linear.app/org/issue/ENG-99', { openerTabId: 100, title: 'ENG-99 Fix' }),
      // Static hub pages excluded as ungrouped candidates & opener fan-out
      makeTab(102, 'https://paper.dropbox.com/library/all', { title: 'Library' }),
      makeTab(103, 'https://gitlab.example/org/repo/-/merge_requests', { openerTabId: 102, title: 'Merge Requests' }),
      makeTab(104, 'https://app.notion.com/', { title: 'Notion' }), // bare root single-word title
      makeTab(105, 'https://broken.example/page', { title: '404 Not Found', openerTabId: 101 }),
      makeTab(106, 'https://cn.example/err', { title: '页面加载出错', openerTabId: 101 }),
      makeTab(107, 'https://bounce.example/sso', { title: 'SSO', openerTabId: 101 }),
      // Valid behavioral targets blocked from bridging across /library
      makeTab(108, 'https://docs.example/task-one', { title: 'Task One' }),
      makeTab(109, 'https://ci.example/task-two', { title: 'Task Two' }),
    ]

    expect(buildTabGroupSuggestions(snapshot, tabs, [existingGroup], { now })).toEqual([])
  })

  it('detects dynamic hubs (high neighbor spread, low dwell, flat top-2 share) and blocks bridging', () => {
    const t = now - 600_000
    const pages = [
      { id: 1, url: 'https://portal.example/dashboard', title: 'Team Portal' },
      ...Array.from({ length: 10 }, (_, idx) => ({
        id: idx + 2,
        url: `https://task-${idx + 1}.example/item`,
        title: `Task ${idx + 1}`,
      })),
    ]

    // Portal (id 1) switches rapidly (<30s avg dwell) to 10 distinct neighbors with even weight (top-2 share = 20% < 40%)
    const segments: SegmentInput[] = []
    let cursor = t
    for (let i = 0; i < 10; i++) {
      segments.push({ pageId: 1, enterAt: cursor, dwellMs: 5_000 })
      cursor += 6_000
      segments.push({ pageId: i + 2, enterAt: cursor, dwellMs: 25_000 })
      cursor += 26_000
      segments.push({ pageId: 1, enterAt: cursor, dwellMs: 5_000 })
      cursor += 10_000
    }

    const snapshot = makeSnapshot(pages, segments)
    const tabs = [
      makeTab(1, 'https://portal.example/dashboard', { title: 'Team Portal' }),
      makeTab(2, 'https://task-1.example/item', { openerTabId: 1, title: 'Task 1' }),
      makeTab(3, 'https://task-2.example/item', { openerTabId: 1, title: 'Task 2' }),
    ]

    // Portal is a dynamic hub, so it is excluded and cannot group task-1 + task-2 via opener or behavior
    expect(buildTabGroupSuggestions(snapshot, tabs, [], { now })).toEqual([])
  })

  it('allows bidirectional direct switches (without ping-pong) when affinity >= 0.35 and applies 0.5x nav weight', () => {
    const t = now - 2 * 3_600_000
    const group = makeGroup(88, { title: 'RFC Group' })
    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://docs.example/rfc' },
        { id: 2, url: 'https://github.example/org/repo/pull/9' },
      ],
      [
        // Forward switch A -> B (10 min before backward switch, so pingPongCount === 0)
        { pageId: 1, enterAt: t, dwellMs: 20_000, source: 'tab' },
        { pageId: 2, enterAt: t + 22_000, dwellMs: 20_000, source: 'tab' },
        // Backward switch B -> A 10 minutes later
        { pageId: 2, enterAt: t + 620_000, dwellMs: 20_000, source: 'tab' },
        { pageId: 1, enterAt: t + 642_000, dwellMs: 20_000, source: 'tab' },
      ],
    )

    const suggestions = buildTabGroupSuggestions(
      snapshot,
      [makeTab(1, 'https://docs.example/rfc', { groupId: 88 }), makeTab(2, 'https://github.example/org/repo/pull/9')],
      [group],
      { now },
    )
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      kind: 'join',
      targetGroup: group,
    })
    expect(suggestions[0].tabs.map(tab => tab.tabId)).toEqual([2])
  })

  it('grows dense behavioral cores via >= 50% strong neighbor rule and excludes hubs in existing groups from behavioral join', () => {
    const t = now - 300_000
    const group = makeGroup(90, { title: 'Hub Group' })
    // Dense triangle among 1, 2, 3 (ping-pong 1<->2, 1<->3, 2<->3)
    const snapshot = makeSnapshot(
      [
        { id: 1, url: 'https://a.example/spec' },
        { id: 2, url: 'https://b.example/pr' },
        { id: 3, url: 'https://c.example/issue' },
        { id: 4, url: 'https://d.example/home' }, // static hub /home
      ],
      [
        { pageId: 1, enterAt: t, dwellMs: 10_000 },
        { pageId: 2, enterAt: t + 11_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 22_000, dwellMs: 10_000 },
        { pageId: 3, enterAt: t + 33_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 44_000, dwellMs: 10_000 },
        { pageId: 2, enterAt: t + 55_000, dwellMs: 10_000 },
        { pageId: 3, enterAt: t + 66_000, dwellMs: 10_000 },
        { pageId: 2, enterAt: t + 77_000, dwellMs: 10_000 },
        // /home ping-pong with page 1 should still be blocked by static hub isolation
        { pageId: 4, enterAt: t + 100_000, dwellMs: 10_000 },
        { pageId: 1, enterAt: t + 111_000, dwellMs: 10_000 },
        { pageId: 4, enterAt: t + 122_000, dwellMs: 10_000 },
      ],
    )

    const suggestions = buildTabGroupSuggestions(
      snapshot,
      [
        makeTab(4, 'https://d.example/home', { groupId: 90 }),
        makeTab(1, 'https://a.example/spec', { title: 'Auth Spec' }),
        makeTab(2, 'https://b.example/pr', { title: 'Auth PR' }),
        makeTab(3, 'https://c.example/issue', { title: 'Auth Issue' }),
      ],
      [group],
      { now },
    )

    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({ kind: 'create' })
    expect(suggestions[0].tabs.map(tab => tab.tabId)).toEqual([1, 2, 3])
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

  it('integrates L3.5 explicit-only learning: lexical cross-host rescue and personal hub suppression', () => {
    const emptySnapshot = makeSnapshot([], [], now)

    const tabDoc = makeTab(10, 'https://docs.internal/r1', { title: '非标采购单支持退货 – Custom Wiki', index: 0 })
    const tabNotes = makeTab(11, 'https://notes.internal/r2', { title: '(3) 非标采购单支持退货 | Notes', index: 1 })
    expect(buildTabGroupSuggestions(emptySnapshot, [tabDoc, tabNotes], [], { now })).toEqual([])

    const coldLearner = createEmptyLearnerState()
    const rescued = buildTabGroupSuggestions(emptySnapshot, [tabDoc, tabNotes], [], {
      now,
      learnerState: coldLearner,
    })
    expect(rescued).toHaveLength(1)
    expect(rescued[0].tabs.map(t => t.tabId)).toEqual([10, 11])

    const noisyTab = makeTab(12, 'https://noisy.internal/console', { title: '阿里云控制台', index: 2 })
    const baseKey = { canonicalKey: 'https://docs.internal/r1', host: 'docs.internal' }
    const noisyKey = { canonicalKey: 'https://noisy.internal/console', host: 'noisy.internal' }
    let learned = applyGroupAcceptFeedback(coldLearner, [baseKey], [noisyKey], now)
    learned = applyGroupAcceptFeedback(learned, [baseKey], [noisyKey], now + 1000)

    const withHubSnapshot = makeSnapshot(
      [
        { id: 1, url: tabDoc.url!, title: tabDoc.title! },
        { id: 2, url: noisyTab.url!, title: noisyTab.title! },
      ],
      [
        { pageId: 1, enterAt: now - 12_000, dwellMs: 2_000 },
        { pageId: 2, enterAt: now - 9_500, dwellMs: 1_500 },
        { pageId: 1, enterAt: now - 7_500, dwellMs: 2_500 },
      ],
      now,
    )
    const afterSuppression = buildTabGroupSuggestions(withHubSnapshot, [tabDoc, tabNotes, noisyTab], [], {
      now,
      learnerState: learned,
    })
    expect(afterSuppression.every(s => !s.tabs.some(t => t.tabId === 12))).toBe(true)
  })
})
