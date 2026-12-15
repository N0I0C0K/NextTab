import { toast } from 'sonner'
import type { ApplyTabGroupResult } from '@/hooks/useTabGroupSuggestions'
import { t } from '@/utils/i18n'
import type { TabGroupColor, TabGroupSuggestion } from '@/utils/page-activity/tab-groups'

/** Show a unified success toast with Undo and optional L3.5 host-shield feedback. */
export function notifyTabGroupApplied(
  suggestion: TabGroupSuggestion,
  result: ApplyTabGroupResult,
  onUndoGrouping: (tabIds: number[]) => Promise<void>,
  overrides?: { title?: string; color?: TabGroupColor },
) {
  const label =
    suggestion.kind === 'create'
      ? overrides?.title?.trim() || suggestion.suggestedTitle
      : suggestion.targetGroup.title || t('tabGroupUntitled')
  const message =
    suggestion.kind === 'create'
      ? t('tabGroupCreatedToast', [label, String(result.groupedTabIds.length)])
      : t('tabGroupJoinedToast', [label, String(result.groupedTabIds.length)])
  const description = result.shieldedHost ? t('tabGroupHostShieldToast', result.shieldedHost) : undefined

  toast.success(message, {
    ...(description ? { description } : {}),
    action: {
      label: t('undoAction'),
      onClick: () => {
        void onUndoGrouping(result.groupedTabIds)
          .then(() => {
            toast.success(t('tabGroupUndoneToast'))
          })
          .catch(() => {
            toast.error(t('tabGroupUndoFailed'))
          })
      },
    },
  })
}
