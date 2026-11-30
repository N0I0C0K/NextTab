import { useState } from 'react'
import { Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/shared'
import { TabGroupSuggestionCard } from '@/components/shared/custom/tab-group-suggestion-card'
import { t } from '@/utils/i18n'
import type { TabGroupColor, TabGroupSuggestion } from '@/utils/page-activity/tab-groups'

export type TabGroupSuggestionsDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  suggestions: TabGroupSuggestion[]
  onApplySuggestion: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<{ groupId: number; groupedTabIds: number[] }>
  onUndoGrouping: (tabIds: number[]) => Promise<void>
  onDismissSuggestion: (fingerprint: string) => Promise<void>
  onDismissAll: () => Promise<void>
}

/**
 * Review dialog for editing and confirming smart tab group suggestions on the New Tab page.
 */
export function TabGroupSuggestionsDialog({
  open,
  onOpenChange,
  suggestions,
  onApplySuggestion,
  onUndoGrouping,
  onDismissSuggestion,
  onDismissAll,
}: TabGroupSuggestionsDialogProps) {
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const handleApply = async (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => {
    setBusyKey(suggestion.id)
    try {
      const { groupedTabIds } = await onApplySuggestion(suggestion, selectedTabIds, overrides)
      const label =
        suggestion.kind === 'create'
          ? overrides?.title?.trim() || suggestion.suggestedTitle
          : suggestion.targetGroup.title || t('tabGroupUntitled')
      const message =
        suggestion.kind === 'create'
          ? t('tabGroupCreatedToast', [label, String(groupedTabIds.length)])
          : t('tabGroupJoinedToast', [label, String(groupedTabIds.length)])

      toast.success(message, {
        action: {
          label: t('undoAction'),
          onClick: () => {
            void onUndoGrouping(groupedTabIds)
              .then(() => {
                toast.success(t('tabGroupUndoneToast'))
              })
              .catch(() => {
                toast.error(t('tabGroupUndoFailed'))
              })
          },
        },
      })
    } catch {
      toast.error(t('tabGroupApplyFailed'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleDismiss = async (fingerprint: string) => {
    setBusyKey(fingerprint)
    try {
      await onDismissSuggestion(fingerprint)
    } finally {
      setBusyKey(null)
    }
  }

  const handleDismissAll = async () => {
    setBusyKey('all')
    try {
      await onDismissAll()
      onOpenChange(false)
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="nt-tab-group-dialog" data-testid="tab-group-suggestions-dialog">
        <DialogHeader className="nt-tab-group-dialog-header">
          <DialogTitle className="nt-tab-group-dialog-title">
            <Sparkles size={15} className="sg-sparkle" aria-hidden="true" />
            <span>{t('tabGroupDialogTitle')}</span>
          </DialogTitle>
          <DialogDescription className="nt-tab-group-dialog-desc">
            {suggestions.length > 0
              ? t('tabGroupDialogSubtitle', String(suggestions.length))
              : t('tabGroupDialogEmpty')}
          </DialogDescription>
        </DialogHeader>

        <div className="nt-tab-group-dialog-body">
          {suggestions.length > 0 ? (
            suggestions.map(suggestion => (
              <TabGroupSuggestionCard
                key={suggestion.id}
                suggestion={suggestion}
                busy={busyKey !== null}
                onApply={handleApply}
                onDismiss={handleDismiss}
              />
            ))
          ) : (
            <div className="nt-tab-group-empty">
              <p>{t('tabGroupDialogEmpty')}</p>
            </div>
          )}
        </div>

        <div className="nt-tab-group-dialog-footer">
          <span className="nt-tab-group-footer-hint">{t('tabGroupDialogFooterHint')}</span>
          <div className="nt-tab-group-footer-actions">
            <span className="nt-tab-group-footer-count">{t('tabGroupRemainingCount', String(suggestions.length))}</span>
            {suggestions.length > 0 && (
              <button
                type="button"
                className="sg-btn-ghost"
                disabled={busyKey !== null}
                data-testid="tab-group-dismiss-all"
                onClick={() => void handleDismissAll()}>
                {t('tabGroupDismissAll')}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
