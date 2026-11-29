import { useEffect, useState } from 'react'
import { ACTIVITY_SNAPSHOT_MESSAGE, type ActivitySnapshot } from '@/utils/page-activity/model'

async function fetchActivitySnapshot(): Promise<ActivitySnapshot | null> {
  if (chrome.extension?.inIncognitoContext || !chrome.runtime?.sendMessage) return null
  try {
    const response = (await chrome.runtime.sendMessage({
      type: ACTIVITY_SNAPSHOT_MESSAGE,
      incognito: false,
    })) as ActivitySnapshot | null | undefined
    if (!response || !Array.isArray(response.pages) || !Array.isArray(response.events)) return null
    return response
  } catch {
    return null
  }
}

/**
 * Resolve the current New Tab window context (windowId and incognito boundary) and read
 * the foreground activity snapshot when enabled in normal windows, refreshing on reentry.
 */
export function useNewTabActivityContext(enabled: boolean) {
  const [windowContext, setWindowContext] = useState<{ windowId?: number; incognito: boolean }>(() => ({
    incognito: Boolean(chrome.extension?.inIncognitoContext),
  }))
  const [snapshot, setSnapshot] = useState<ActivitySnapshot | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const currentTab =
          typeof chrome?.tabs?.getCurrent === 'function'
            ? await chrome.tabs.getCurrent().catch(() => undefined)
            : undefined
        if (cancelled) return
        if (currentTab && typeof currentTab.windowId === 'number') {
          setWindowContext({
            windowId: currentTab.windowId,
            incognito: Boolean(currentTab.incognito || chrome.extension?.inIncognitoContext),
          })
          return
        }
        const currentWindow =
          typeof chrome?.windows?.getCurrent === 'function'
            ? await chrome.windows.getCurrent().catch(() => undefined)
            : undefined
        if (!cancelled && currentWindow && typeof currentWindow.id === 'number') {
          setWindowContext({
            windowId: currentWindow.id,
            incognito: Boolean(currentWindow.incognito || chrome.extension?.inIncognitoContext),
          })
        }
      } catch {
        // Ignore environment context lookup failures
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const active = enabled && !windowContext.incognito

  useEffect(() => {
    if (!active) {
      setSnapshot(null)
      return
    }

    let disposed = false
    let revision = 0
    let timer: number | undefined
    let needsRefresh = document.visibilityState !== 'visible'

    const load = async () => {
      const requestId = ++revision
      const next = await fetchActivitySnapshot()
      if (!disposed && requestId === revision) {
        setSnapshot(next)
      }
    }

    const cancelScheduled = () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
        timer = undefined
      }
    }

    const returnToPage = () => {
      if (document.visibilityState !== 'visible') return
      needsRefresh = false
      cancelScheduled()
      timer = window.setTimeout(() => {
        timer = undefined
        if (document.visibilityState === 'visible') void load()
      }, 75)
    }

    const leavePage = () => {
      needsRefresh = true
      cancelScheduled()
    }

    const onVisibility = () => {
      if (document.visibilityState !== 'visible') leavePage()
      else if (needsRefresh) returnToPage()
    }

    const onFocus = () => {
      if (needsRefresh) returnToPage()
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) returnToPage()
    }

    const onVisitRemoved = () => {
      cancelScheduled()
      void load()
    }

    void load()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', leavePage)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    chrome.history?.onVisitRemoved?.addListener(onVisitRemoved)

    return () => {
      disposed = true
      revision += 1
      cancelScheduled()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', leavePage)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
      chrome.history?.onVisitRemoved?.removeListener(onVisitRemoved)
    }
  }, [active])

  return {
    windowId: windowContext.windowId,
    incognito: windowContext.incognito,
    snapshot: active ? snapshot : null,
  }
}
