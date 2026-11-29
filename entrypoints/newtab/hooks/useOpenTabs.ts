import { useCallback, useEffect, useRef, useState } from 'react'
import { queryProfileTabs } from '../services/return-pages'

export function useProfileTabsState(enabled = true) {
  const [tabs, setTabs] = useState<chrome.tabs.Tab[]>([])
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [reload, setReload] = useState(0)
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const revisionRef = useRef(0)

  const refresh = useCallback(async () => {
    if (!enabledRef.current) return
    const request = ++revisionRef.current
    try {
      const items = await queryProfileTabs()
      if (enabledRef.current && request === revisionRef.current) {
        setTabs(items)
        setLoaded(true)
        setError(false)
      }
    } catch {
      if (enabledRef.current && request === revisionRef.current) setError(true)
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      revisionRef.current += 1
      setLoaded(false)
      setTabs(previous => (previous.length ? [] : previous))
      return
    }
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const runRefresh = async () => {
      const request = ++revisionRef.current
      try {
        const items = await queryProfileTabs()
        if (!cancelled && request === revisionRef.current) {
          setTabs(items)
          setLoaded(true)
          setError(false)
        }
      } catch {
        if (!cancelled && request === revisionRef.current) setError(true)
      }
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void runRefresh(), 100)
    }
    void runRefresh()
    chrome.tabs.onCreated.addListener(schedule)
    chrome.tabs.onRemoved.addListener(schedule)
    chrome.tabs.onUpdated.addListener(schedule)
    chrome.tabs.onMoved.addListener(schedule)
    chrome.tabs.onAttached.addListener(schedule)
    chrome.tabs.onDetached.addListener(schedule)
    chrome.tabs.onReplaced.addListener(schedule)
    return () => {
      cancelled = true
      clearTimeout(timer)
      chrome.tabs.onCreated.removeListener(schedule)
      chrome.tabs.onRemoved.removeListener(schedule)
      chrome.tabs.onUpdated.removeListener(schedule)
      chrome.tabs.onMoved.removeListener(schedule)
      chrome.tabs.onAttached.removeListener(schedule)
      chrome.tabs.onDetached.removeListener(schedule)
      chrome.tabs.onReplaced.removeListener(schedule)
    }
  }, [enabled, reload])
  return { tabs, error, loading: enabled && !loaded, refresh, retry: () => setReload(value => value + 1) }
}

export function useOpenTabs(enabled = true) {
  return useProfileTabsState(enabled).tabs
}
