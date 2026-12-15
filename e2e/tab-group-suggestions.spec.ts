import type { Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import type { ActivitySnapshot } from '../utils/page-activity/model'
import { expect, test } from './fixtures'

declare global {
  interface Window {
    sgTest: {
      groupCalls: Array<{ tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }>
      groupUpdateCalls: Array<{ groupId: number; title?: string; color?: string }>
      ungroupCalls: number[][]
    }
  }
}

test.use({ extensionLocale: 'zh-CN' })

const SCREENSHOT_DIR = path.resolve('artifacts/requirements/smart-tab-groups')

function svgIcon(color: string, letter: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" rx="3" fill="${color}"/><text x="8" y="12" text-anchor="middle" font-size="10" font-family="sans-serif" fill="white">${letter}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

function createFixtureState(options?: { private?: boolean }) {
  const now = Date.now()
  const incognito = Boolean(options?.private)

  const snapshot: ActivitySnapshot = {
    now,
    bytes: 1024,
    activeViewId: null,
    pages: [
      {
        id: 1,
        url: 'https://paper.example/feeds-debug',
        key: 'https://paper.example/feeds-debug',
        title: '2026/11/21 上新推荐出现大量空 feeds',
      },
      {
        id: 2,
        url: 'https://github.example/duckdb/issues/1',
        key: 'https://github.example/duckdb/issues/1',
        title: 'duckdb crashes when unnest(), COUNT',
      },
      {
        id: 3,
        url: 'https://shop.example/item/mexico-66',
        key: 'https://shop.example/item/mexico-66',
        title: '休闲运动鞋商品详情页 · 测试对比',
      },
      {
        id: 4,
        url: 'https://linear.example/issue/CES-9062',
        key: 'https://linear.example/issue/CES-9062',
        title: 'CES-9062 新品类线下降价接入数仓',
      },
      {
        id: 5,
        url: 'https://dataworks.example/task/9062',
        key: 'https://dataworks.example/task/9062',
        title: 'DataWorks - 数仓任务 9062',
      },
    ],
    events: [
      // Cluster 1: pages 1 <-> 2 <-> 3 ping-pong & sequence in same session
      { id: 1, viewId: 'v1', pageId: 1, type: 'enter', source: 'tab', at: now - 300_000 },
      { id: 2, viewId: 'v1', pageId: 1, type: 'leave', source: 'tab', at: now - 260_000 },
      { id: 3, viewId: 'v2', pageId: 2, type: 'enter', source: 'tab', at: now - 259_000 },
      { id: 4, viewId: 'v2', pageId: 2, type: 'leave', source: 'tab', at: now - 220_000 },
      { id: 5, viewId: 'v3', pageId: 1, type: 'enter', source: 'tab', at: now - 219_000 },
      { id: 6, viewId: 'v3', pageId: 1, type: 'leave', source: 'tab', at: now - 180_000 },
      { id: 7, viewId: 'v4', pageId: 3, type: 'enter', source: 'tab', at: now - 179_000 },
      { id: 8, viewId: 'v4', pageId: 3, type: 'leave', source: 'tab', at: now - 140_000 },
      { id: 9, viewId: 'v5', pageId: 1, type: 'enter', source: 'tab', at: now - 139_000 },
      { id: 10, viewId: 'v5', pageId: 1, type: 'leave', source: 'tab', at: now - 100_000 },
      // Cluster 2: page 4 (already in group 701) <-> page 5 (ungrouped)
      { id: 11, viewId: 'v6', pageId: 4, type: 'enter', source: 'tab', at: now - 90_000 },
      { id: 12, viewId: 'v6', pageId: 4, type: 'leave', source: 'tab', at: now - 70_000 },
      { id: 13, viewId: 'v7', pageId: 5, type: 'enter', source: 'tab', at: now - 69_000 },
      { id: 14, viewId: 'v7', pageId: 5, type: 'leave', source: 'tab', at: now - 40_000 },
      { id: 15, viewId: 'v8', pageId: 4, type: 'enter', source: 'tab', at: now - 39_000 },
      { id: 16, viewId: 'v8', pageId: 4, type: 'leave', source: 'tab', at: now - 20_000 },
    ],
  }

  const tabs: chrome.tabs.Tab[] = [
    {
      id: 101,
      windowId: 1,
      index: 0,
      groupId: -1,
      pinned: false,
      active: false,
      incognito,
      highlighted: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      url: 'https://paper.example/feeds-debug',
      title: '2026/11/21 上新推荐出现大量空 feeds – Dropbox Paper',
      favIconUrl: svgIcon('#0061ff', 'D'),
    },
    {
      id: 102,
      windowId: 1,
      index: 1,
      groupId: -1,
      openerTabId: 101,
      pinned: false,
      active: false,
      incognito,
      highlighted: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      url: 'https://github.example/duckdb/issues/1',
      title: 'duckdb crashes when unnest(), COUNT – GitHub',
      favIconUrl: svgIcon('#18181b', 'G'),
    },
    {
      id: 103,
      windowId: 1,
      index: 2,
      groupId: -1,
      openerTabId: 101,
      pinned: false,
      active: false,
      incognito,
      highlighted: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      url: 'https://shop.example/item/mexico-66',
      title: '休闲运动鞋商品详情页 · 干扰标签示例',
      favIconUrl: svgIcon('#16a34a', 'S'),
    },
    {
      id: 201,
      windowId: 1,
      index: 3,
      groupId: 701,
      pinned: false,
      active: false,
      incognito,
      highlighted: false,
      selected: false,
      discarded: false,
      autoDiscardable: true,
      url: 'https://linear.example/issue/CES-9062',
      title: 'CES-9062 新品类线下降价接入数仓',
      favIconUrl: svgIcon('#5e6ad2', 'L'),
    },
    {
      id: 202,
      windowId: 1,
      index: 4,
      groupId: -1,
      openerTabId: 201,
      pinned: false,
      active: true,
      incognito,
      highlighted: true,
      selected: true,
      discarded: false,
      autoDiscardable: true,
      url: 'https://dataworks.example/task/9062',
      title: 'DataWorks - 数仓任务 9062',
      favIconUrl: svgIcon('#ff6a00', 'A'),
    },
  ]

  const groups: chrome.tabGroups.TabGroup[] = [
    {
      id: 701,
      windowId: 1,
      title: 'CES-9062 线下降价',
      color: 'blue',
      collapsed: false,
    },
  ]

  return { snapshot, tabs, groups }
}

async function installMockChromeApis(page: Page, options?: { private?: boolean }) {
  const fixture = createFixtureState(options)
  await page.addInitScript(
    ({ fixture, options }) => {
      const state = {
        groupCalls: [] as Array<{ tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }>,
        groupUpdateCalls: [] as Array<{ groupId: number; title?: string; color?: string }>,
        ungroupCalls: [] as number[][],
      }
      Object.assign(window, { sgTest: state })
      Object.defineProperty(window, 'close', { value: () => {} })

      let nextGroupId = 800
      const mockTabs = fixture.tabs.map(t => ({ ...t }))
      const mockGroups = fixture.groups.map(g => ({ ...g }))
      const incognito = Boolean(options?.private)

      const originalSend = chrome.runtime.sendMessage.bind(chrome.runtime)
      Object.defineProperty(chrome.runtime, 'sendMessage', {
        configurable: true,
        value: async (message: { type?: string; incognito?: boolean }) => {
          if (message?.type === 'nexttab:page-activity-snapshot') {
            if (message.incognito || incognito) {
              return { pages: [], events: [], activeViewId: null, now: Date.now(), bytes: 0 }
            }
            return fixture.snapshot
          }
          return originalSend(message)
        },
      })

      Object.defineProperty(chrome.tabs, 'getCurrent', {
        configurable: true,
        value: async () => ({
          id: 900,
          windowId: 1,
          incognito,
          url: 'chrome-extension://test/newtab.html',
          title: 'New Tab',
          active: true,
          highlighted: true,
          index: 5,
          pinned: false,
          selected: true,
          discarded: false,
          autoDiscardable: true,
        }),
      })

      Object.defineProperty(chrome.windows, 'getCurrent', {
        configurable: true,
        value: async () => ({ id: 1, incognito, focused: true, type: 'normal' }),
      })

      Object.defineProperty(chrome.tabs, 'query', {
        configurable: true,
        value: async (query: chrome.tabs.QueryInfo = {}) => {
          let result = mockTabs.map(t => ({ ...t }))
          if (query.active) {
            result = result.filter(t => t.active)
          }
          if (typeof query.windowId === 'number') {
            result = result.filter(t => t.windowId === query.windowId)
          }
          return result
        },
      })

      Object.defineProperty(chrome.tabs, 'get', {
        configurable: true,
        value: async (tabId: number) => {
          const found = mockTabs.find(t => t.id === tabId)
          if (!found) throw new Error(`Missing tab ${tabId}`)
          return { ...found }
        },
      })

      Object.defineProperty(chrome.tabs, 'group', {
        configurable: true,
        value: async (opts: {
          tabIds: number | number[]
          groupId?: number
          createProperties?: { windowId?: number }
        }) => {
          const ids = Array.isArray(opts.tabIds) ? [...opts.tabIds] : [opts.tabIds]
          state.groupCalls.push({ tabIds: ids, groupId: opts.groupId, createProperties: opts.createProperties })
          let targetGroupId = opts.groupId
          if (targetGroupId === undefined) {
            targetGroupId = nextGroupId++
            mockGroups.push({
              id: targetGroupId,
              windowId: opts.createProperties?.windowId ?? 1,
              title: '',
              color: 'grey',
              collapsed: false,
            })
          }
          for (const tab of mockTabs) {
            if (tab.id !== undefined && ids.includes(tab.id)) {
              tab.groupId = targetGroupId
            }
          }
          return targetGroupId
        },
      })

      Object.defineProperty(chrome.tabs, 'ungroup', {
        configurable: true,
        value: async (tabIds: number | number[]) => {
          const ids = Array.isArray(tabIds) ? [...tabIds] : [tabIds]
          state.ungroupCalls.push(ids)
          for (const tab of mockTabs) {
            if (tab.id !== undefined && ids.includes(tab.id)) {
              tab.groupId = -1
            }
          }
          // Prune groups with 0 tabs
          for (let i = mockGroups.length - 1; i >= 0; i--) {
            const gid = mockGroups[i].id
            if (!mockTabs.some(t => t.groupId === gid)) {
              mockGroups.splice(i, 1)
            }
          }
        },
      })

      Object.defineProperty(chrome, 'tabGroups', {
        configurable: true,
        value: {
          query: async (query: { windowId?: number } = {}) => {
            return mockGroups
              .filter(g => query.windowId === undefined || g.windowId === query.windowId)
              .map(g => ({ ...g }))
          },
          get: async (groupId: number) => {
            const found = mockGroups.find(g => g.id === groupId)
            if (!found) throw new Error(`Missing group ${groupId}`)
            return { ...found }
          },
          update: async (groupId: number, props: { title?: string; color?: chrome.tabGroups.TabGroup['color'] }) => {
            state.groupUpdateCalls.push({ groupId, title: props.title, color: props.color })
            const found = mockGroups.find(g => g.id === groupId)
            if (found) {
              if (props.title !== undefined) found.title = props.title
              if (props.color !== undefined) found.color = props.color
            }
            return found ? { ...found } : undefined
          },
          onCreated: { addListener: () => {}, removeListener: () => {} },
          onUpdated: { addListener: () => {}, removeListener: () => {} },
          onRemoved: { addListener: () => {}, removeListener: () => {} },
        },
      })

      Object.defineProperty(chrome.history, 'search', {
        configurable: true,
        value: async () => [],
      })
    },
    { fixture, options },
  )
}

test('New Tab smart tab group pill & dialog: edit title/color, uncheck tab, apply, undo, join, and dismiss', async ({
  page,
  extensionId,
}) => {
  await mkdir(SCREENSHOT_DIR, { recursive: true })
  await page.goto(`chrome-extension://${extensionId}/newtab.html`)
  await page.evaluate(() =>
    chrome.storage.local.set({
      'onboarding-completed-key': true,
      'theme-storage-key': 'light',
      'settings-storage': {
        showRecentPages: true,
        showTabGroupSuggestions: true,
        showOpenTabsInQuickUrlMenu: true,
      },
      'context-preferences-storage': { dismissedRelations: [], dismissedGroupFingerprints: [] },
      'quick-url-item-storage-key': [
        { id: '1', title: 'Linear', url: 'https://linear.example/' },
        { id: '2', title: 'GitHub', url: 'https://github.example/' },
        { id: '3', title: 'Dropbox Paper', url: 'https://paper.example/' },
      ],
    }),
  )
  await installMockChromeApis(page)
  await page.reload()

  const groupsTab = page.getByTestId('return-groups-tab')
  await expect(groupsTab).toBeVisible()
  await expect(groupsTab).toContainText('可归组')
  await expect(groupsTab).toContainText('2')

  await groupsTab.click()
  const groupsPanel = page.getByTestId('return-groups-panel')
  await expect(groupsPanel).toBeVisible()
  await expect(groupsPanel.getByTestId('return-group-card')).toHaveCount(2)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-groups-tab-light.png') })

  // Capture narrow and dark states of the inline Return Pages Groups tab
  await page.setViewportSize({ width: 390, height: 700 })
  expect(await groupsPanel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-groups-tab-narrow.png') })

  await page.setViewportSize({ width: 1280, height: 860 })
  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'dark' }))
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-groups-tab-dark.png') })
  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'light' }))
  await expect(page.locator('html')).not.toHaveClass(/dark/)

  // Verify inline exclusion (hover-reveal) & restore directly inside the Return Pages tab
  const inlineCreateCard = groupsPanel.locator('[data-suggestion-kind="create"]')
  const noisyRow = inlineCreateCard.locator('[data-testid="return-group-member"]', { hasText: '干扰标签示例' })
  await noisyRow.hover()
  await noisyRow.getByTestId('return-group-exclude').click()
  await expect(inlineCreateCard.getByTestId('return-group-apply')).toContainText('归组 (2)')
  await inlineCreateCard.getByTestId('return-group-restore').click()
  await expect(inlineCreateCard.getByTestId('return-group-apply')).toContainText('归组 (3)')

  await page.getByTestId('return-groups-open-dialog').click()
  const dialog = page.getByTestId('tab-group-suggestions-dialog')
  await expect(dialog).toBeVisible()

  const cards = dialog.getByTestId('tab-group-suggestion-card')
  await expect(cards).toHaveCount(2)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-dialog-light.png') })

  // Narrow viewport check inside dialog
  await page.setViewportSize({ width: 390, height: 700 })
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox()
      return box ? box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 700 : false
    })
    .toBe(true)
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-dialog-narrow.png') })

  // Dark mode check
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'dark' }))
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(dialog).toHaveCSS('background-color', 'rgb(22, 22, 24)')
  await page.waitForTimeout(200)
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'newtab-dialog-dark.png') })
  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'light' }))
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')

  // Locate the 'create' card, uncheck the distracting 3rd tab, edit title, pick purple
  const createCard = dialog.locator('[data-suggestion-kind="create"]')
  await expect(createCard).toBeVisible()
  await createCard.locator('label', { hasText: '干扰标签示例' }).locator('input[type="checkbox"]').uncheck()
  await expect(createCard.getByTestId('tab-group-apply-card')).toContainText('创建分组 (2)')

  const titleInput = createCard.getByRole('textbox', { name: '分组名称' })
  await titleInput.fill('空 feeds 排查')
  await createCard.locator('[data-tab-group-color="purple"]').click()
  await expect(createCard.locator('[data-tab-group-color="purple"]')).toHaveAttribute('aria-checked', 'true')

  await createCard.getByTestId('tab-group-apply-card').click()

  await expect.poll(() => page.evaluate(() => window.sgTest.groupCalls.length)).toBe(1)
  expect(await page.evaluate(() => window.sgTest.groupCalls[0])).toEqual({
    tabIds: [101, 102],
    createProperties: { windowId: 1 },
  })
  expect(await page.evaluate(() => window.sgTest.groupUpdateCalls[0])).toEqual({
    groupId: 800,
    title: '空 feeds 排查',
    color: 'purple',
  })

  // Undo toast appears and clicking Undo ungroups [101, 102]
  const toastUndo = page.getByRole('button', { name: '撤销', exact: true })
  await expect(toastUndo).toBeVisible()
  await toastUndo.click()
  await expect.poll(() => page.evaluate(() => window.sgTest.ungroupCalls.length)).toBe(1)
  expect(await page.evaluate(() => window.sgTest.ungroupCalls[0])).toEqual([101, 102])
  await expect(dialog.locator('[data-suggestion-kind="create"]')).toBeVisible()

  // Apply 'join' card to existing group 701
  const joinCard = dialog.locator('[data-suggestion-kind="join"]')
  await expect(joinCard).toContainText('CES-9062 线下降价')
  await expect(joinCard).toContainText('已有 1 个标签')
  await joinCard.getByTestId('tab-group-apply-card').click()

  await expect.poll(() => page.evaluate(() => window.sgTest.groupCalls.length)).toBe(2)
  expect(await page.evaluate(() => window.sgTest.groupCalls[1])).toEqual({
    tabIds: [202],
    groupId: 701,
  })
  await expect(dialog.locator('[data-suggestion-kind="join"]')).toHaveCount(0)

  // Dismiss the remaining 'create' card and verify persistence across reload
  await dialog.locator('[data-suggestion-kind="create"]').getByTestId('tab-group-dismiss-card').click()
  await expect(cards).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(groupsTab).toHaveCount(0)

  await page.reload()
  await expect(page.getByTestId('return-groups-tab')).toHaveCount(0)

  // Verify settings switch toggles showTabGroupSuggestions and resetTabGroupLearner works cleanly
  await page.evaluate(() =>
    chrome.storage.local.set({
      'context-preferences-storage': { dismissedRelations: [], dismissedGroupFingerprints: [] },
    }),
  )
  await expect(page.getByTestId('return-groups-tab')).toBeVisible()
  await page.getByTestId('settings-trigger').click()
  const resetLearnerBtn = page.getByTestId('reset-tab-group-learner')
  await expect(resetLearnerBtn).toBeVisible()
  await resetLearnerBtn.click()
  const sgSwitch = page.getByTestId('show-tab-group-suggestions')
  await expect(sgSwitch).toHaveAttribute('aria-checked', 'true')
  await sgSwitch.click()
  await expect(sgSwitch).toHaveAttribute('aria-checked', 'false')

  // Verify production-accessible activity log export in Settings -> Data
  await page.getByTestId('settings-tab-data').click()
  await expect(page.getByTestId('settings-export-events')).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(page.getByTestId('return-groups-tab')).toHaveCount(0)
})

test('Popup 32px banner & Alt+4 compact grouping view: apply, inline Undo, Esc, and responsive viewports', async ({
  page,
  extensionId,
}) => {
  await mkdir(SCREENSHOT_DIR, { recursive: true })
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.evaluate(() =>
    chrome.storage.local.set({
      'theme-storage-key': 'light',
      'settings-storage': {
        showRecentPages: true,
        showTabGroupSuggestions: true,
      },
      'context-preferences-storage': { dismissedRelations: [], dismissedGroupFingerprints: [] },
      'quick-url-item-storage-key': Array.from({ length: 8 }, (_, index) => ({
        id: String(index),
        title: `Site ${index}`,
        url: `https://site${index}.example/`,
      })),
    }),
  )
  await installMockChromeApis(page)
  await page.reload()

  const container = page.locator('.popup-container')
  const banner = page.getByTestId('popup-group-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toContainText('2 组可整理标签（4 个页面）')

  await page.setViewportSize({ width: 480, height: 700 })
  expect(await container.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await container.screenshot({ path: path.join(SCREENSHOT_DIR, 'popup-banner-480-light.png') })

  // Enter groups view via Alt+4
  const search = page.getByRole('combobox')
  await search.press('Alt+4')
  await expect(container).toHaveAttribute('data-view', 'groups')
  await expect(page.getByTestId('popup-group-list')).toBeVisible()
  await expect(page.getByTestId('tab-group-suggestion-card')).toHaveCount(2)

  // Verify 480x700 groups view screenshot & zero overflow
  expect(await container.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await container.screenshot({ path: path.join(SCREENSHOT_DIR, 'popup-groups-480-light.png') })

  // Verify 320x700 narrow groups view & zero overflow
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await container.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await container.screenshot({ path: path.join(SCREENSHOT_DIR, 'popup-groups-320-light.png') })

  // Verify 480x360 short dark groups view & zero overflow
  await page.setViewportSize({ width: 480, height: 360 })
  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'dark' }))
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.waitForTimeout(200)
  expect(await container.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await container.screenshot({ path: path.join(SCREENSHOT_DIR, 'popup-groups-480-360-dark.png') })

  await page.evaluate(() => chrome.storage.local.set({ 'theme-storage-key': 'light' }))
  await page.setViewportSize({ width: 480, height: 700 })

  // Test repeat Alt+4 scrolls back to top
  const content = page.locator('.popup-content')
  await content.evaluate(el => {
    el.scrollTop = 120
  })
  await page.keyboard.press('Alt+4')
  await expect.poll(() => content.evaluate(el => el.scrollTop)).toBe(0)

  // Apply the 'create' card via Enter inside its title input
  const createCard = page.locator('[data-suggestion-kind="create"]')
  const input = createCard.getByRole('textbox', { name: '分组名称' })
  await input.fill('Popup 归组')
  await input.press('Enter')

  await expect.poll(() => page.evaluate(() => window.sgTest.groupCalls.length)).toBe(1)
  expect(await page.evaluate(() => window.sgTest.groupUpdateCalls[0]?.title)).toBe('Popup 归组')

  // Inline Undo toast appears and works
  const inlineToast = page.getByTestId('popup-group-undo-toast')
  await expect(inlineToast).toBeVisible()
  await expect(inlineToast).toContainText('Popup 归组')
  await page.getByTestId('popup-group-undo-btn').click()

  await expect.poll(() => page.evaluate(() => window.sgTest.ungroupCalls.length)).toBe(1)
  await expect(inlineToast).toHaveCount(0)
  await expect(page.getByTestId('tab-group-suggestion-card')).toHaveCount(2)

  // Return to home via Escape and verify search combobox focus
  await page.keyboard.press('Escape')
  await expect(container).toHaveAttribute('data-view', 'home')
  await expect(search).toBeFocused()
  await expect(banner).toBeVisible()
})

test('Incognito Popup never displays smart tab group banner', async ({ page, extensionId }) => {
  await page.goto(`chrome-extension://${extensionId}/popup.html`)
  await page.evaluate(() =>
    chrome.storage.local.set({
      'settings-storage': {
        showRecentPages: true,
        showTabGroupSuggestions: true,
      },
      'context-preferences-storage': { dismissedRelations: [], dismissedGroupFingerprints: [] },
    }),
  )
  await installMockChromeApis(page, { private: true })
  await page.reload()

  await expect(page.locator('.popup-content')).toHaveAttribute('aria-busy', 'false')
  await expect(page.getByTestId('popup-group-banner')).toHaveCount(0)
  await page.getByRole('combobox').press('Alt+4')
  await expect(page.locator('.popup-container')).toHaveAttribute('data-view', 'home')
})
