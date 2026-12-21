import { recordFirefoxFavicon } from '@/utils/firefox-favicon-cache'
import { isFirefoxExtension } from '@/utils/url'

export function startFirefoxFaviconCacheService() {
  if (!isFirefoxExtension() || chrome.extension?.inIncognitoContext) return

  chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab.incognito || !tab.url || !tab.favIconUrl) return
    if (!changeInfo.favIconUrl && changeInfo.status !== 'complete') return
    void recordFirefoxFavicon(tab.url, tab.favIconUrl)
  })

  if (typeof chrome.tabs?.query === 'function') {
    void chrome.tabs
      .query({})
      .then(tabs => {
        for (const tab of tabs) {
          if (tab.incognito || tab.discarded || !tab.url || !tab.favIconUrl) continue
          void recordFirefoxFavicon(tab.url, tab.favIconUrl)
        }
      })
      .catch(() => {})
  }
}
