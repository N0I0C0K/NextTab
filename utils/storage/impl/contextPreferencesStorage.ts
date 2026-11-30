import { storage } from 'wxt/utils/storage'
import { updateStorageItem } from '../core'

export const MAX_DISMISSED_RELATIONS = 200
export const MAX_DISMISSED_GROUPS = 100

export type DismissedRelation = {
  anchorKey: string
  candidateKey: string
  at: number
}

export type DismissedGroupFingerprint = {
  fingerprint: string
  at: number
}

export type ContextPreferences = {
  dismissedRelations: DismissedRelation[]
  dismissedGroupFingerprints?: DismissedGroupFingerprint[]
}

export const contextPreferencesStorage = storage.defineItem<ContextPreferences>('local:context-preferences-storage', {
  fallback: { dismissedRelations: [], dismissedGroupFingerprints: [] },
})

/** Persist a dismissed (anchorKey, candidateKey) relation with LRU eviction capped at 200 entries. */
export async function dismissRelatedPage(
  anchorKey: string,
  candidateKey: string,
  at = Date.now(),
): Promise<ContextPreferences> {
  return updateStorageItem(contextPreferencesStorage, current => {
    const filtered = (current.dismissedRelations ?? []).filter(
      item => !(item.anchorKey === anchorKey && item.candidateKey === candidateKey),
    )
    const next = [{ anchorKey, candidateKey, at }, ...filtered]
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_DISMISSED_RELATIONS)
    return { ...current, dismissedRelations: next }
  })
}

export async function clearDismissedForAnchor(anchorKey: string): Promise<ContextPreferences> {
  return updateStorageItem(contextPreferencesStorage, current => ({
    ...current,
    dismissedRelations: (current.dismissedRelations ?? []).filter(item => item.anchorKey !== anchorKey),
  }))
}

export function getDismissedSet(preferences: ContextPreferences, anchorKey: string): Set<string> {
  const dismissed = new Set<string>()
  for (const relation of preferences.dismissedRelations ?? []) {
    if (relation.anchorKey === anchorKey) dismissed.add(relation.candidateKey)
  }
  return dismissed
}

/** Persist dismissed tab group fingerprints with LRU eviction capped at 100 entries. */
export async function dismissGroupSuggestions(fingerprints: string[], at = Date.now()): Promise<ContextPreferences> {
  const unique = [...new Set(fingerprints.filter(Boolean))]
  if (unique.length === 0) return contextPreferencesStorage.getValue()
  const incoming = new Set(unique)
  return updateStorageItem(contextPreferencesStorage, current => {
    const existing = (current.dismissedGroupFingerprints ?? []).filter(item => !incoming.has(item.fingerprint))
    const next = [...unique.map(fingerprint => ({ fingerprint, at })), ...existing]
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_DISMISSED_GROUPS)
    return {
      ...current,
      dismissedRelations: current.dismissedRelations ?? [],
      dismissedGroupFingerprints: next,
    }
  })
}

/** Persist a single dismissed tab group suggestion fingerprint. */
export async function dismissGroupSuggestion(fingerprint: string, at = Date.now()): Promise<ContextPreferences> {
  return dismissGroupSuggestions([fingerprint], at)
}

export function getDismissedGroupSet(preferences: ContextPreferences): Set<string> {
  const dismissed = new Set<string>()
  for (const item of preferences.dismissedGroupFingerprints ?? []) {
    dismissed.add(item.fingerprint)
  }
  return dismissed
}
