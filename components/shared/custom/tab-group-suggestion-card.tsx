import './tab-group-suggestion-card.css'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Input } from '@/components/shared/ui/input'
import { QuickLinkIcon } from '@/components/shared/custom/quick-link-icon'
import { t, type MessageKey } from '@/utils/i18n'
import { TAB_GROUP_COLORS, type TabGroupColor, type TabGroupSuggestion } from '@/utils/page-activity/tab-groups'

const COLOR_LABEL_KEYS: Record<TabGroupColor, MessageKey> = {
  blue: 'tabGroupColorBlue',
  purple: 'tabGroupColorPurple',
  green: 'tabGroupColorGreen',
  cyan: 'tabGroupColorCyan',
  yellow: 'tabGroupColorYellow',
  pink: 'tabGroupColorPink',
  red: 'tabGroupColorRed',
  grey: 'tabGroupColorGrey',
}

export type TabGroupSuggestionCardProps = {
  suggestion: TabGroupSuggestion
  compact?: boolean
  busy?: boolean
  onApply: (
    suggestion: TabGroupSuggestion,
    selectedTabIds: number[],
    overrides?: { title?: string; color?: TabGroupColor },
  ) => Promise<void> | void
  onDismiss: (fingerprint: string) => Promise<void> | void
}

/**
 * Interactive card for reviewing a single smart tab group suggestion (create or join),
 * supporting title/color editing, checkbox deselection, Enter-to-apply, and dismissal.
 */
export function TabGroupSuggestionCard({
  suggestion,
  compact = false,
  busy = false,
  onApply,
  onDismiss,
}: TabGroupSuggestionCardProps) {
  const isCreate = suggestion.kind === 'create'
  const [title, setTitle] = useState(isCreate ? suggestion.suggestedTitle : '')
  const [color, setColor] = useState<TabGroupColor>(isCreate ? suggestion.suggestedColor : 'blue')
  const [uncheckedIds, setUncheckedIds] = useState<Set<number>>(() => new Set())
  const dirtyTitleRef = useRef(false)
  const dirtyColorRef = useRef(false)
  const colorButtonsRef = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (suggestion.kind === 'create') {
      if (!dirtyTitleRef.current) setTitle(suggestion.suggestedTitle)
      if (!dirtyColorRef.current) setColor(suggestion.suggestedColor)
    }
  }, [suggestion])

  const selectedTabIds = useMemo(
    () => suggestion.tabs.filter(tab => !uncheckedIds.has(tab.tabId)).map(tab => tab.tabId),
    [suggestion.tabs, uncheckedIds],
  )

  const minRequired = isCreate ? 2 : 1
  const canApply = selectedTabIds.length >= minRequired && !busy

  const handleToggleTab = (tabId: number) => {
    setUncheckedIds(previous => {
      const next = new Set(previous)
      if (next.has(tabId)) next.delete(tabId)
      else next.add(tabId)
      return next
    })
  }

  const handleApply = () => {
    if (!canApply) return
    if (isCreate) {
      void onApply(suggestion, selectedTabIds, { title, color })
    } else {
      void onApply(suggestion, selectedTabIds)
    }
  }

  const handleTitleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      handleApply()
    }
  }

  const handleColorKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % TAB_GROUP_COLORS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + TAB_GROUP_COLORS.length) % TAB_GROUP_COLORS.length
    }
    if (nextIndex < 0) return
    event.preventDefault()
    const nextColor = TAB_GROUP_COLORS[nextIndex]
    dirtyColorRef.current = true
    setColor(nextColor)
    colorButtonsRef.current[nextIndex]?.focus()
  }

  const hintText =
    isCreate && selectedTabIds.length < 2
      ? t('tabGroupMinCreateHint')
      : !isCreate && selectedTabIds.length < 1
        ? t('tabGroupMinJoinHint')
        : t('tabGroupSelectedCount', [String(selectedTabIds.length), String(suggestion.tabs.length)])

  const dismissLabel = compact
    ? t('tabGroupDismissShort')
    : t(isCreate ? 'tabGroupDismissGroup' : 'tabGroupDismissItem')

  const applyLabel = isCreate
    ? t('tabGroupCreateAction', String(selectedTabIds.length))
    : t('tabGroupJoinAction', String(selectedTabIds.length))

  return (
    <article
      className={compact ? 'sg-card is-compact' : 'sg-card'}
      data-testid="tab-group-suggestion-card"
      data-suggestion-kind={suggestion.kind}
      data-suggestion-id={suggestion.id}>
      <div className="sg-card-top">
        <div className="sg-card-title-area">
          <div className="sg-mode-row">
            <span className="sg-mode-badge">{t(isCreate ? 'tabGroupNewBadge' : 'tabGroupJoinBadge')}</span>
          </div>
          {isCreate ? (
            <div className="sg-name-row">
              <Input
                type="text"
                className="sg-name-input"
                value={title}
                disabled={busy}
                aria-label={t('tabGroupNameAriaLabel')}
                placeholder={t('tabGroupNamePlaceholder')}
                onChange={event => {
                  dirtyTitleRef.current = true
                  setTitle(event.target.value)
                }}
                onKeyDown={handleTitleKeyDown}
              />
              <div className="sg-color-picker" role="radiogroup" aria-label={t('tabGroupColorGroupLabel')}>
                {TAB_GROUP_COLORS.map((itemColor, index) => {
                  const selected = color === itemColor
                  const label = t(COLOR_LABEL_KEYS[itemColor])
                  return (
                    <button
                      key={itemColor}
                      ref={element => {
                        colorButtonsRef.current[index] = element
                      }}
                      type="button"
                      className="sg-color-dot"
                      role="radio"
                      aria-checked={selected}
                      aria-label={label}
                      title={label}
                      disabled={busy}
                      data-tab-group-color={itemColor}
                      style={{ '--dot-color': `var(--tg-${itemColor})` } as CSSProperties}
                      onClick={() => {
                        dirtyColorRef.current = true
                        setColor(itemColor)
                      }}
                      onKeyDown={event => handleColorKeyDown(event, index)}
                    />
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="sg-name-row">
              <div
                className="sg-existing-pill"
                style={{ '--group-color': `var(--tg-${suggestion.targetGroup.color})` } as CSSProperties}>
                <span className="sg-existing-dot" aria-hidden="true" />
                <span className="sg-existing-title">{suggestion.targetGroup.title || t('tabGroupUntitled')}</span>
                <span className="sg-existing-meta">
                  {t('tabGroupExistingCount', String(suggestion.targetGroup.tabCount))}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="sg-tab-list">
        {suggestion.tabs.map(tab => {
          const checked = !uncheckedIds.has(tab.tabId)
          return (
            <label
              key={tab.tabId}
              className={checked ? 'sg-tab-item' : 'sg-tab-item is-unchecked'}
              title={`${tab.title} — ${tab.url}`}>
              <input
                type="checkbox"
                className="sg-checkbox"
                checked={checked}
                disabled={busy}
                onChange={() => handleToggleTab(tab.tabId)}
              />
              <QuickLinkIcon url={tab.url} title={tab.title} iconUrl={tab.iconUrl} className="sg-tab-fav" />
              {compact ? (
                <span className="sg-tab-meta-stack">
                  <span className="sg-tab-title">{tab.title}</span>
                  <span className="sg-tab-domain">{tab.host || tab.url}</span>
                </span>
              ) : (
                <>
                  <span className="sg-tab-title">{tab.title}</span>
                  <span className="sg-tab-domain">{tab.host || tab.url}</span>
                </>
              )}
            </label>
          )
        })}
      </div>

      <div className="sg-card-footer">
        <span className="sg-card-hint">{hintText}</span>
        <div className="sg-card-actions">
          <button
            type="button"
            className="sg-btn-ghost"
            disabled={busy}
            data-testid="tab-group-dismiss-card"
            onClick={() => void onDismiss(suggestion.fingerprint)}>
            {dismissLabel}
          </button>
          <button
            type="button"
            className="sg-btn-primary"
            disabled={!canApply}
            data-testid="tab-group-apply-card"
            onClick={handleApply}>
            {applyLabel}
          </button>
        </div>
      </div>
    </article>
  )
}
