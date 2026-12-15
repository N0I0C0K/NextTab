import '@/components/shared/custom/tab-group-suggestion-card.css'
import { useState, type CSSProperties } from 'react'
import { ArrowRight, X } from 'lucide-react'
import { toast } from 'sonner'
import type { ApplyTabGroupResult } from '@/hooks/useTabGroupSuggestions'
import { QuickLinkIcon } from '@/components/shared/custom/quick-link-icon'
import { t } from '@/utils/i18n'
import type { TabGroupColor, TabGroupSuggestion } from '@/utils/page-activity/tab-groups'
import { notifyTabGroupApplied } from '../tab-group-suggestions/toast'

const MAX_INLINE_GROUPS = 2

export type ReturnGroupSuggestionsTabProps = {
  suggestions: TabGroupSuggestion[]
  onOpenDialog: () => void
  onApplySuggestion: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<ApplyTabGroupResult>
  onUndoGrouping: (tabIds: number[]) => Promise<void>
  onDismissSuggestion: (fingerprint: string) => Promise<void>
}

/**
 * Clean single-column smart tab group suggestions rendered inside the Return Pages card.
 */
export function ReturnGroupSuggestionsTab({
  suggestions,
  onOpenDialog,
  onApplySuggestion,
  onUndoGrouping,
  onDismissSuggestion,
}: ReturnGroupSuggestionsTabProps) {
  const [removedById, setRemovedById] = useState<Record<string, number[]>>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  const toggleExclude = (suggestionId: string, tabId: number) => {
    setRemovedById(previous => {
      const current = previous[suggestionId] ?? []
      const exists = current.includes(tabId)
      const next = exists ? current.filter(id => id !== tabId) : [...current, tabId]
      return { ...previous, [suggestionId]: next }
    })
  }

  const restoreSuggestionTabs = (suggestionId: string) => {
    setRemovedById(previous => {
      const next = { ...previous }
      delete next[suggestionId]
      return next
    })
  }

  const handleApply = async (suggestion: TabGroupSuggestion, selectedTabIds: number[]) => {
    setBusyId(suggestion.id)
    try {
      const result = await onApplySuggestion(suggestion, selectedTabIds)
      restoreSuggestionTabs(suggestion.id)
      notifyTabGroupApplied(suggestion, result, onUndoGrouping)
    } catch {
      toast.error(t('tabGroupApplyFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const handleDismiss = async (suggestion: TabGroupSuggestion) => {
    setBusyId(suggestion.id)
    try {
      await onDismissSuggestion(suggestion.fingerprint)
      restoreSuggestionTabs(suggestion.id)
    } catch {
      toast.error(t('tabGroupApplyFailed'))
    } finally {
      setBusyId(null)
    }
  }

  const visibleSuggestions = suggestions.slice(0, MAX_INLINE_GROUPS)

  return (
    <>
      <div className="nt-return-groups-list" data-testid="return-groups-panel">
        {visibleSuggestions.map(suggestion => {
          const isCreate = suggestion.kind === 'create'
          const removedIds = new Set(removedById[suggestion.id] ?? [])
          const keptTabs = suggestion.tabs.filter(tab => !removedIds.has(tab.tabId))
          const removedCount = suggestion.tabs.length - keptTabs.length
          const minRequired = isCreate ? 2 : 1
          const canApply = keptTabs.length >= minRequired && busyId === null
          const color = isCreate ? suggestion.suggestedColor : suggestion.targetGroup.color
          const title = isCreate
            ? suggestion.suggestedTitle
            : t('tabGroupReturnJoinTitle', suggestion.targetGroup.title || t('tabGroupUntitled'))
          const applyLabel = isCreate
            ? t('tabGroupReturnApplyAction', String(keptTabs.length))
            : t('tabGroupReturnJoinAction', String(keptTabs.length))

          return (
            <div
              key={suggestion.id}
              className="nt-return-group-block"
              data-testid="return-group-card"
              data-suggestion-kind={suggestion.kind}
              data-suggestion-id={suggestion.id}>
              <div className="nt-return-group-head">
                <button
                  type="button"
                  className="nt-return-group-title-btn"
                  title={t('tabGroupReturnEditHint')}
                  onClick={onOpenDialog}>
                  <span
                    className="nt-return-group-dot"
                    style={{ '--group-color': `var(--tg-${color})` } as CSSProperties}
                    aria-hidden="true"
                  />
                  <span className="nt-return-group-title">{title}</span>
                </button>
                <div className="nt-return-group-actions">
                  <button
                    type="button"
                    className="sg-btn-ghost"
                    disabled={busyId !== null}
                    data-testid="return-group-dismiss"
                    onClick={() => void handleDismiss(suggestion)}>
                    {t('tabGroupDismissShort')}
                  </button>
                  <button
                    type="button"
                    className="sg-btn-primary"
                    disabled={!canApply}
                    data-testid="return-group-apply"
                    onClick={() =>
                      void handleApply(
                        suggestion,
                        keptTabs.map(tab => tab.tabId),
                      )
                    }>
                    {applyLabel}
                  </button>
                </div>
              </div>

              {keptTabs.map(tab => (
                <div
                  key={tab.tabId}
                  className="nt-return-group-member"
                  data-testid="return-group-member"
                  data-tab-id={tab.tabId}>
                  <QuickLinkIcon url={tab.url} title={tab.title} iconUrl={tab.iconUrl} className="sg-tab-fav" />
                  <span className="nt-return-group-member-title" title={`${tab.title} — ${tab.url}`}>
                    {tab.title}
                  </span>
                  <span className="nt-return-group-member-host">{tab.host}</span>
                  <button
                    type="button"
                    className="nt-return-group-exclude"
                    disabled={busyId !== null}
                    aria-label={t('tabGroupExcludeTabAction', tab.title)}
                    title={t('tabGroupExcludeTabAction', tab.title)}
                    data-testid="return-group-exclude"
                    onClick={() => toggleExclude(suggestion.id, tab.tabId)}>
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              ))}

              {removedCount > 0 && (
                <div className="nt-return-group-restore-bar">
                  <span className={canApply ? undefined : 'nt-return-group-warn'}>
                    {canApply
                      ? t('tabGroupRemovedCountHint', String(removedCount))
                      : t(isCreate ? 'tabGroupMinCreateHint' : 'tabGroupMinJoinHint')}
                  </span>
                  <button
                    type="button"
                    className="nt-return-group-restore-btn"
                    data-testid="return-group-restore"
                    onClick={() => restoreSuggestionTabs(suggestion.id)}>
                    {t('tabGroupRestoreExcluded')}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>

      <button
        type="button"
        className="nt-view-all"
        data-testid="return-groups-open-dialog"
        data-return-footer
        onClick={onOpenDialog}>
        {suggestions.length > MAX_INLINE_GROUPS
          ? t('tabGroupReturnViewAll', String(suggestions.length))
          : t('tabGroupReturnEditInDialog')}{' '}
        <ArrowRight size={14} aria-hidden="true" />
      </button>
    </>
  )
}
