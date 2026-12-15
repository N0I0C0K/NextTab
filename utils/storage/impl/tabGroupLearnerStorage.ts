import { storage } from 'wxt/utils/storage'
import { updateStorageItem } from '../core'
import {
  applyGroupAcceptFeedback,
  applyGroupDismissFeedback,
  applyNativeGroupFeedback,
  createEmptyLearnerState,
  normalizeLearnerState,
  type LearnerTabRef,
  type TabGroupLearnerState,
} from '@/utils/page-activity/tab-group-learner'

export const tabGroupLearnerStorage = storage.defineItem<TabGroupLearnerState>('local:tab-group-learner-storage', {
  fallback: createEmptyLearnerState(),
})

export async function recordTabGroupAccept(
  keptTabs: readonly LearnerTabRef[],
  removedTabs: readonly LearnerTabRef[],
  now = Date.now(),
): Promise<{ previous: TabGroupLearnerState; next: TabGroupLearnerState }> {
  let previous = createEmptyLearnerState()
  const next = await updateStorageItem(tabGroupLearnerStorage, current => {
    previous = normalizeLearnerState(current)
    return applyGroupAcceptFeedback(previous, keptTabs, removedTabs, now)
  })
  return { previous, next }
}

export async function restoreTabGroupLearnerState(snapshot: TabGroupLearnerState): Promise<TabGroupLearnerState> {
  const normalized = normalizeLearnerState(snapshot)
  await tabGroupLearnerStorage.setValue(normalized)
  return normalized
}

export async function recordTabGroupDismiss(
  tabs: readonly LearnerTabRef[],
  now = Date.now(),
): Promise<TabGroupLearnerState> {
  return updateStorageItem(tabGroupLearnerStorage, current =>
    applyGroupDismissFeedback(normalizeLearnerState(current), tabs, now),
  )
}

export async function recordNativeTabGroup(hosts: readonly string[], now = Date.now()): Promise<TabGroupLearnerState> {
  return updateStorageItem(tabGroupLearnerStorage, current =>
    applyNativeGroupFeedback(normalizeLearnerState(current), hosts, now),
  )
}

export async function resetTabGroupLearner(): Promise<TabGroupLearnerState> {
  const empty = createEmptyLearnerState()
  await tabGroupLearnerStorage.setValue(empty)
  return empty
}
