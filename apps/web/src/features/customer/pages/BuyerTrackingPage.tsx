import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { STATUS_DETAILS } from '../tracking/customerTrackingApi'
import {
  getSharedPublicTracking,
  PublicTrackingError,
  type BuyerTrackingResult,
} from '../tracking/publicTrackingApi'
import './BuyerTrackingPage.css'

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Colombo',
  }).format(new Date(value))
}

export const BuyerTrackingPage = () => {
  const { search } = useLocation()
  const shareToken = new URLSearchParams(search).get('shareToken') ?? ''
  const [tracking, setTracking] = useState<{
    shareToken: string
    result: BuyerTrackingResult | null
    error: string | null
    loading: boolean
  }>(() => ({
    shareToken,
    result: null,
    error: shareToken
      ? null
      : 'This buyer link is invalid or expired. Ask the merchant for a new link.',
    loading: Boolean(shareToken),
  }))
  const currentTracking = tracking.shareToken === shareToken
    ? tracking
    : {
        shareToken,
        result: null,
        error: shareToken
          ? null
          : 'This buyer link is invalid or expired. Ask the merchant for a new link.',
        loading: Boolean(shareToken),
      }

  useEffect(() => {
    const controller = new AbortController()
    if (shareToken) {
      void (async () => {
        try {
          const result = await getSharedPublicTracking(shareToken, controller.signal)
          if (!controller.signal.aborted) {
            setTracking({ shareToken, result, error: null, loading: false })
          }
        } catch (cause: unknown) {
          if (controller.signal.aborted) return
          setTracking({
            shareToken,
            result: null,
            error: cause instanceof PublicTrackingError
              ? cause.message
              : 'Tracking is temporarily unavailable. Please try again.',
            loading: false,
          })
        }
      })()
    }

    return () => controller.abort()
  }, [shareToken])

  return (
    <main className="buyer-tracking" aria-labelledby="buyer-tracking-title">
      <div className="buyer-tracking__brand" aria-label="SwiftDrop">
        <svg
          width="32"
          height="32"
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M16 3L28 9.5V22.5L16 29L4 22.5V9.5L16 3ZM16 3V16M16 16L28 9.5M16 16L4 9.5M16 16V29"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </svg>
        <span>SwiftDrop</span>
      </div>

      <section className="buyer-tracking__card" aria-labelledby="buyer-tracking-title">
        <h1 id="buyer-tracking-title" className="buyer-tracking__title">
          Delivery tracking
        </h1>
        <p className="buyer-tracking__instructions">
          This link shows details for one parcel. Keep it private.
        </p>

        <div className="buyer-tracking__confirmation" role="status" aria-live="polite">
          {currentTracking.loading && <p>Loading parcel tracking…</p>}
          {currentTracking.error && (
            <p className="buyer-tracking__error" role="alert">{currentTracking.error}</p>
          )}
        </div>

        {currentTracking.result && (
          <section className="buyer-tracking__result" aria-labelledby="buyer-tracking-result-title">
            <div className="buyer-tracking__result-heading">
              <h2 id="buyer-tracking-result-title">Current delivery status</h2>
              <span className={`buyer-tracking__badge buyer-tracking__badge--${STATUS_DETAILS[currentTracking.result.status].tone}`}>
                {STATUS_DETAILS[currentTracking.result.status].label}
              </span>
            </div>
            {currentTracking.result.updatedAt && (
              <p className="buyer-tracking__updated">
                Last updated:{' '}
                <time dateTime={currentTracking.result.updatedAt}>
                  {formatTimestamp(currentTracking.result.updatedAt)} (Sri Lanka time)
                </time>
              </p>
            )}

            <div className="buyer-tracking__sections">
              <section className="buyer-tracking__details" aria-labelledby="buyer-tracking-details-title">
                <h3 id="buyer-tracking-details-title">Delivery details</h3>
                <dl className="buyer-tracking__details-list">
                  {currentTracking.result.orderRef && (
                    <div>
                      <dt>Order reference</dt>
                      <dd>{currentTracking.result.orderRef}</dd>
                    </div>
                  )}
                  {currentTracking.result.recipientName && (
                    <div>
                      <dt>Recipient</dt>
                      <dd>{currentTracking.result.recipientName}</dd>
                    </div>
                  )}
                  {currentTracking.result.destination && (
                    <div>
                      <dt>Delivery address</dt>
                      <dd>{currentTracking.result.destination}</dd>
                    </div>
                  )}
                  {(currentTracking.result.packageSize !== undefined || currentTracking.result.weightKg !== undefined) && (
                    <div>
                      <dt>Parcel</dt>
                      <dd>
                        {currentTracking.result.packageSize ?? 'Size unavailable'}
                        {currentTracking.result.weightKg == null ? '' : ` · ${currentTracking.result.weightKg} kg`}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              <section className="buyer-tracking__timeline-section" aria-labelledby="buyer-tracking-timeline-title">
                <h3 id="buyer-tracking-timeline-title">Delivery timeline</h3>
                {currentTracking.result.history.length ? (
                  <ol className="buyer-tracking__timeline" aria-label="Delivery timeline">
                    {currentTracking.result.history.map((event, index) => (
                      <li key={`${event.status}-${event.occurredAt}-${index}`}>
                        <span className={`buyer-tracking__badge buyer-tracking__badge--${STATUS_DETAILS[event.status].tone}`}>
                          {STATUS_DETAILS[event.status].label}
                        </span>
                        <time dateTime={event.occurredAt}>
                          {formatTimestamp(event.occurredAt)} (Sri Lanka time)
                        </time>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="buyer-tracking__empty">
                    No tracking events have been recorded yet. The status above is the current parcel status.
                  </p>
                )}
              </section>
            </div>
          </section>
        )}
      </section>
    </main>
  )
}
