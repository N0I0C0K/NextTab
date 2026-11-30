import { Sparkles, X } from 'lucide-react'
import { t } from '@/utils/i18n'
import type { TabGroupSuggestion } from '@/utils/page-activity/tab-groups'

export type TabGroupSuggestionBannerProps = {
  suggestions: TabGroupSuggestion[]
  onReview: () => void
  onDismissAll: () => Promise<void> | void
}

/**
 * Subtle single-line suggestion pill on the New Tab page; renders nothing (0px) when empty.
 */
export function TabGroupSuggestionBanner({ suggestions, onReview, onDismissAll }: TabGroupSuggestionBannerProps) {
  if (suggestions.length === 0) return null

  const tabCount = suggestions.reduce((sum, suggestion) => sum + suggestion.tabs.length, 0)
  const summary =
    suggestions.length === 1
      ? t('tabGroupBannerSummaryOne', String(tabCount))
      : t('tabGroupBannerSummary', [String(suggestions.length), String(tabCount)])

  return (
    <div className="nt-group-pill-slot">
      <div className="nt-group-pill" role="region" aria-label={t('tabGroupDialogTitle')} data-testid="tab-group-banner">
        <div className="nt-group-pill-copy">
          <Sparkles size={14} className="sg-sparkle" aria-hidden="true" />
          <span className="nt-group-pill-text" title={summary}>
            {summary}
          </span>
        </div>
        <div className="nt-group-pill-actions">
          <button type="button" className="sg-btn-primary" data-testid="tab-group-review-btn" onClick={onReview}>
            {t('tabGroupBannerReview')}
          </button>
          <button
            type="button"
            className="nt-icon-dismiss"
            data-testid="tab-group-dismiss-banner"
            aria-label={t('tabGroupBannerDismiss')}
            title={t('tabGroupBannerDismiss')}
            onClick={() => void onDismissAll()}>
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  )
}
