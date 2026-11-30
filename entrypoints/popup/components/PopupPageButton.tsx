import { ArrowUpRight, CornerUpRight, X } from 'lucide-react'
import type { MouseEvent, KeyboardEvent } from 'react'
import { QuickLinkIcon } from '@/components/shared/custom/quick-link-icon'
import { t } from '@/utils/i18n'
import { popupHost, type PopupPage } from '../popup-pages'
import { popupAction, type PopupModifiers } from '../popup-keyboard'

export function PopupPageButton({
  item,
  tile,
  previewIndex,
  currentWindowId,
  currentHost,
  showHost = false,
  disabled,
  selected,
  listbox,
  total,
  column,
  modifiers,
  onOpen,
  onDismiss,
}: {
  item: PopupPage
  tile: boolean
  previewIndex: number
  currentWindowId?: number
  currentHost?: string | null
  showHost?: boolean
  disabled: boolean
  selected: boolean
  listbox: boolean
  total: number
  column: number
  modifiers: PopupModifiers
  onOpen: (page: PopupPage, event: MouseEvent | KeyboardEvent) => Promise<void>
  onDismiss?: (page: PopupPage) => void
}) {
  const isTab = item.tabId !== undefined
  const isHistory = item.id.startsWith('history:')
  const itemHost = item.host ?? popupHost(item.url)
  const includeHost = Boolean(itemHost && (itemHost !== currentHost || showHost))
  let detail: string
  if (isTab) {
    const windowLabel = t(item.windowId === currentWindowId ? 'popupThisWindow' : 'popupOtherWindow')
    detail = includeHost ? `${itemHost} · ${windowLabel}` : windowLabel
  } else if (item.source === 'bookmark') {
    detail = itemHost ? `${itemHost} · ${t('popupSourceBookmark')}` : t('popupSourceBookmark')
  } else if (item.source === 'saved') {
    detail = itemHost ? `${itemHost} · ${t('popupSourceSaved')}` : item.url
  } else if ((isHistory || item.source === 'related' || item.source === 'recent') && item.lastVisitTime) {
    const timeLabel = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(item.lastVisitTime)
    detail = includeHost ? `${itemHost} · ${timeLabel}` : timeLabel
  } else {
    detail = itemHost || item.url
  }
  const button = (
    <button
      type="button"
      id={`popup-result-${encodeURIComponent(item.id)}`}
      role={listbox ? 'option' : 'gridcell'}
      tabIndex={-1}
      aria-selected={selected}
      aria-posinset={listbox ? previewIndex + 1 : undefined}
      aria-setsize={listbox ? total : undefined}
      aria-colindex={listbox ? undefined : column + 1}
      data-popup-result={item.id}
      data-testid={tile ? 'popup-quick-link' : 'popup-page-row'}
      data-preview-index={previewIndex}
      data-popup-index={previewIndex}
      data-modified={selected && (modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey)}
      className={tile ? 'popup-quick-link' : 'popup-page-row'}
      title={`${item.title}\n${item.url}`}
      aria-label={item.title}
      aria-describedby={selected ? 'popup-current-action' : undefined}
      disabled={disabled}
      onClick={event => void onOpen(item, event)}>
      <QuickLinkIcon
        url={item.url}
        title={item.title}
        iconUrl={item.iconUrl}
        className={tile ? 'popup-quick-link-icon' : 'popup-row-icon popup-quick-link-icon'}
      />
      {tile ? (
        <span className="popup-quick-link-label">{item.title}</span>
      ) : (
        <>
          <span className="popup-row-copy">
            <span className="popup-row-title">{item.title}</span>
            <span className="popup-row-detail">{detail}</span>
          </span>
          <span className="popup-row-action">
            {isTab && <span className="popup-live-dot" />}
            {selected && <kbd aria-hidden="true">↵</kbd>}
            <span className="popup-row-action-label">
              {t(popupAction(item, selected ? modifiers : { ctrlKey: false, metaKey: false, shiftKey: false }))}
            </span>
            {isTab ? <CornerUpRight size={13} /> : <ArrowUpRight size={13} />}
          </span>
        </>
      )}
    </button>
  )
  if (!tile && item.dismissable && onDismiss) {
    return (
      <div className="popup-page-row-wrap" data-dismissable="true" role="presentation">
        {button}
        <button
          type="button"
          tabIndex={-1}
          className="popup-row-dismiss"
          data-testid="popup-dismiss-related"
          aria-label={t('popupDismissRelated')}
          title={t('popupDismissRelated')}
          disabled={disabled}
          onClick={event => {
            event.stopPropagation()
            onDismiss(item)
          }}>
          <X size={13} />
        </button>
      </div>
    )
  }
  return button
}
