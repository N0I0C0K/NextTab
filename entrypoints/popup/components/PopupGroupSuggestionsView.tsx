import { TabGroupSuggestionCard } from '@/components/shared/custom/tab-group-suggestion-card'
import { t } from '@/utils/i18n'
import type { TabGroupColor, TabGroupSuggestion } from '@/utils/page-activity/tab-groups'

export type PopupGroupSuggestionsViewProps = {
  suggestions: TabGroupSuggestion[]
  busyKey: string | null
  onApply: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<void>
  onDismiss: (fingerprint: string) => Promise<void>
}

/**
 * Compact scrollable list of smart tab group suggestion cards inside the toolbar popup.
 */
export function PopupGroupSuggestionsView({
  suggestions,
  busyKey,
  onApply,
  onDismiss,
}: PopupGroupSuggestionsViewProps) {
  if (suggestions.length === 0) {
    return <p className="popup-empty">{t('tabGroupDialogEmpty')}</p>
  }

  return (
    <div className="popup-group-cards" data-testid="popup-group-list">
      {suggestions.map(suggestion => (
        <TabGroupSuggestionCard
          key={suggestion.id}
          suggestion={suggestion}
          compact
          busy={busyKey !== null}
          onApply={onApply}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  )
}
