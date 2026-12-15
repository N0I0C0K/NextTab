import './App.css'
import { BrandMark } from '@/components/shared/custom/brand-mark'
import { Suspense, useEffect, useRef, useState } from 'react'
import { CommandModule, SettingPanel, ScrollLinkCardPage, OnboardingDialog, AddButton } from './components'
import type { CommandModuleRef } from './components/command'
import { useStorage } from '@/utils'
import { contextPreferencesStorage, settingStorage, tabGroupLearnerStorage } from '@/utils/storage'
import { t } from '@/utils/i18n'
import { useTabGroupSuggestions } from '@/hooks/useTabGroupSuggestions'
import { QuickLinkSortMenu } from './components/link-card/quick-link-sort-menu'
import { ReturnPagesSection } from './components/return-pages'
import { TabGroupSuggestionsDialog } from './components/tab-group-suggestions'
import { useProfileTabsState } from './hooks/useOpenTabs'
import { useNewTabActivityContext } from './hooks/useActivitySnapshot'

function TimeDisplay() {
  const [time, setTime] = useState(() => new Date())

  useEffect(() => {
    let timer: number
    const update = () => {
      window.clearTimeout(timer)
      const now = new Date()
      setTime(now)
      // Recalculate each time, so throttling never shifts the minute boundary.
      timer = window.setTimeout(update, 60_000 - (now.getTime() % 60_000))
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') update()
    }
    update()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', update)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', update)
    }
  }, [])

  return (
    <div className="nt-time-block">
      <time className="nt-clock" dateTime={time.toTimeString().slice(0, 5)}>
        {time.toLocaleTimeString(chrome.i18n.getUILanguage(), { hour: '2-digit', minute: '2-digit', hour12: false })}
      </time>
      <p className="nt-date">
        {time.toLocaleDateString(chrome.i18n.getUILanguage(), { month: 'long', day: 'numeric', weekday: 'long' })}
      </p>
    </div>
  )
}

export default function NewTab() {
  const settings = useStorage(settingStorage)
  const contextPreferences = useStorage(contextPreferencesStorage)
  const learnerState = useStorage(tabGroupLearnerStorage)
  const commandRef = useRef<CommandModuleRef>(null)
  const [groupDialogOpen, setGroupDialogOpen] = useState(false)
  const showRecentPages = settings.showRecentPages ?? true
  const groupSuggestionsEnabled = showRecentPages && (settings.showTabGroupSuggestions ?? true)
  const { tabs, refresh: refreshTabs } = useProfileTabsState(
    showRecentPages || settings.showOpenTabsInQuickUrlMenu || groupSuggestionsEnabled,
  )
  const { windowId, incognito, snapshot } = useNewTabActivityContext(groupSuggestionsEnabled)
  const {
    suggestions: groupSuggestions,
    applySuggestion,
    undoGrouping,
    dismissSuggestion,
    dismissAll,
  } = useTabGroupSuggestions({
    enabled: groupSuggestionsEnabled,
    incognito,
    windowId,
    tabs,
    snapshot,
    preferences: contextPreferences,
    learnerState,
    onRefreshTabs: refreshTabs,
  })

  return (
    <div
      className="nt-page"
      onDoubleClick={event => {
        if (event.target === event.currentTarget && settings.doubleClickBackgroundFocusCommand) {
          commandRef.current?.focus()
        }
      }}>
      <header className="nt-topbar">
        <div className="nt-brand" aria-label="NextTab">
          <BrandMark />
          <span>NextTab</span>
        </div>
        <SettingPanel />
      </header>

      <main className="nt-main">
        <TimeDisplay />
        <section className="nt-search-section" aria-label={t('searchCommandPlaceholder')}>
          <CommandModule ref={commandRef} className="nt-command" />
        </section>
        {showRecentPages && (
          <Suspense fallback={null}>
            <ReturnPagesSection
              tabs={tabs}
              groupSuggestions={groupSuggestions}
              onApplyGroupSuggestion={applySuggestion}
              onUndoGroupSuggestion={undoGrouping}
              onDismissGroupSuggestion={dismissSuggestion}
              onOpenGroupDialog={() => setGroupDialogOpen(true)}
            />
          </Suspense>
        )}
        <section className="nt-links-section" aria-labelledby="nt-links-title">
          <div className="nt-section-heading">
            <h2 id="nt-links-title">{t('quickLinksHeading')}</h2>
            <div className="flex items-center gap-1">
              <QuickLinkSortMenu />
              <AddButton />
            </div>
          </div>
          <ScrollLinkCardPage tabs={tabs} />
        </section>
      </main>
      <TabGroupSuggestionsDialog
        open={groupDialogOpen}
        onOpenChange={setGroupDialogOpen}
        suggestions={groupSuggestions}
        onApplySuggestion={applySuggestion}
        onUndoGrouping={undoGrouping}
        onDismissSuggestion={dismissSuggestion}
        onDismissAll={dismissAll}
      />
      <OnboardingDialog />
    </div>
  )
}
