import { beforeEach, describe, expect, it } from 'vitest'
import { fakeBrowser } from 'wxt/testing/fake-browser'
import {
  exampleThemeStorage,
  importAllDataFromText,
  quickUrlItemsStorage,
  settingStorage,
  updateSettings,
} from '@/utils/storage'

describe('settings import', () => {
  beforeEach(() => fakeBrowser.reset())

  it('deep-merges partial legacy settings and normalizes device-local wallpaper mode', async () => {
    await updateSettings({
      autoFocusCommandInput: true,
      mqttSettings: { username: 'preserved-user' },
    })

    const result = await importAllDataFromText(
      JSON.stringify({
        version: '0.1.0',
        settings: {
          showBookmarksInQuickUrlMenu: false,
          wallpaperType: 'local',
          mqttSettings: { enabled: true },
        },
      }),
    )

    expect(result.warnings).toEqual([])
    expect(await settingStorage.getValue()).toMatchObject({
      showBookmarksInQuickUrlMenu: false,
      autoFocusCommandInput: true,
      wallpaperType: 'url',
      mqttSettings: { enabled: true, username: 'preserved-user' },
    })
  })

  it('imports valid sections while warning about invalid independent sections', async () => {
    const result = await importAllDataFromText(
      JSON.stringify({
        theme: 'dark',
        settings: { autoFocusCommandInput: 'yes' },
        quickUrls: [{ id: 'invalid', title: 'Invalid URL', url: 'not a URL' }],
      }),
    )

    expect(await exampleThemeStorage.getValue()).toBe('dark')
    expect(await quickUrlItemsStorage.getValue()).toEqual([])
    expect((await settingStorage.getValue()).autoFocusCommandInput).toBe(false)
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings[0]).toContain('settings:')
    expect(result.warnings[1]).toContain('quickUrls:')
  })

  it('imports the quick-link sort preference without changing the links', async () => {
    await quickUrlItemsStorage.setValue([
      { id: 'z', title: 'Zulu', url: 'https://z.example.com/' },
      { id: 'a', title: 'Alpha', url: 'https://a.example.com/' },
    ])
    const result = await importAllDataFromText(JSON.stringify({ settings: { quickUrlSortMode: 'alphabetical' } }))

    expect(result.warnings).toEqual([])
    expect((await settingStorage.getValue()).quickUrlSortMode).toBe('alphabetical')
    expect((await quickUrlItemsStorage.getValue()).map(item => item.id)).toEqual(['z', 'a'])
  })

  it('imports the recent pages and tab group suggestions visibility settings', async () => {
    const result = await importAllDataFromText(
      JSON.stringify({ settings: { showRecentPages: false, showTabGroupSuggestions: false } }),
    )

    expect(result.warnings).toEqual([])
    expect((await settingStorage.getValue()).showRecentPages).toBe(false)
    expect((await settingStorage.getValue()).showTabGroupSuggestions).toBe(false)
  })

  it('ignores retired settings in older backup files', async () => {
    const result = await importAllDataFromText(
      JSON.stringify({
        settings: {
          retiredFeature: true,
          autoFocusCommandInput: true,
        },
      }),
    )

    expect(result.warnings).toEqual([])
    expect((await settingStorage.getValue()).autoFocusCommandInput).toBe(true)
    expect(await settingStorage.getValue()).not.toHaveProperty('retiredFeature')
  })

  it.each([
    ['malformed JSON', '{'],
    ['an array', '[]'],
    ['an unrelated object', JSON.stringify({ unknown: true })],
  ])('rejects %s at the file boundary', async (_label, content) => {
    await expect(importAllDataFromText(content)).rejects.toThrow('Failed to parse import file:')
  })
})
