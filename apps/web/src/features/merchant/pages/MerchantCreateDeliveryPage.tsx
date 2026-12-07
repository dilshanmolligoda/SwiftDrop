import { useEffect, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Check, Copy, MapPin, Package, Receipt, User } from 'lucide-react'
import { ApiError } from '../../../api/client'
import {
  merchantDeliveriesApi,
  type CreatedMerchantDelivery,
  type DeliveryQuote,
  type PackageSize,
} from '../api/merchant-deliveries.api'
import styles from './MerchantCreateDeliveryPage.module.css'

/** Same limits as the API (CreateMerchantDeliveryDto). */
const PHONE_PATTERN = /^\+?[0-9][0-9 ()-]{6,19}$/
const ORDER_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/#]*$/
const MIN_WEIGHT_KG = 0.1
const MAX_WEIGHT_KG = 100

const STEPS = [
  { title: 'Pickup info', icon: MapPin },
  { title: 'Recipient info', icon: User },
  { title: 'Parcel info', icon: Package },
  { title: 'Get quote', icon: Receipt },
] as const

const SIZES: ReadonlyArray<{ value: PackageSize; label: string; hint: string }> = [
  { value: 'SMALL', label: 'Small', hint: 'Fits in a shoebox' },
  { value: 'MEDIUM', label: 'Medium', hint: 'Up to a carry-on bag' },
  { value: 'LARGE', label: 'Large', hint: 'Bigger than a carry-on' },
]

const ZONE_LABELS: Record<DeliveryQuote['zoneCategory'], string> = {
  LOCAL_COLOMBO: 'Colombo',
  WESTERN_PROVINCE: 'Western Province',
  ISLAND_WIDE: 'Island-wide',
}

interface DeliveryForm {
  pickupAddress: string
  merchantOrderRef: string
  recipientName: string
  recipientPhone: string
  dropoffAddress: string
  size: PackageSize
  weightKg: string
  notes: string
}

type Errors = Partial<Record<keyof DeliveryForm, string>>

const EMPTY_FORM: DeliveryForm = {
  pickupAddress: '',
  merchantOrderRef: '',
  recipientName: '',
  recipientPhone: '',
  dropoffAddress: '',
  size: 'SMALL',
  weightKg: '',
  notes: '',
}

function validateStep(step: number, form: DeliveryForm): Errors {
  const errors: Errors = {}
  if (step === 0) {
    if (!form.pickupAddress.trim()) errors.pickupAddress = 'Enter the pickup address.'
    const ref = form.merchantOrderRef.trim()
    if (ref && !ORDER_REF_PATTERN.test(ref)) {
      errors.merchantOrderRef = 'Use letters, digits and . _ - / #, starting with a letter or digit.'
    }
  }
  if (step === 1) {
    if (!form.recipientName.trim()) errors.recipientName = "Enter the recipient's name."
    if (!PHONE_PATTERN.test(form.recipientPhone.trim())) {
      errors.recipientPhone = 'Enter a phone number, e.g. +94 77 123 4567.'
    }
    if (!form.dropoffAddress.trim()) errors.dropoffAddress = 'Enter the delivery address.'
  }
  if (step === 2) {
    const weight = Number(form.weightKg)
    if (!form.weightKg || !Number.isFinite(weight) || weight < MIN_WEIGHT_KG || weight > MAX_WEIGHT_KG) {
      errors.weightKg = `Enter a weight from ${MIN_WEIGHT_KG} to ${MAX_WEIGHT_KG} kg.`
    } else if (!/^\d+(\.\d{1,2})?$/.test(form.weightKg.trim())) {
      errors.weightKg = 'Use at most 2 decimals.'
    }
  }
  return errors
}

function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.'
}

const formatLkr = (value: number) => `LKR ${value.toLocaleString('en-LK')}`

/**
 * The merchant portal's Create delivery page: pickup, recipient, parcel, then a
 * fee quote and booking. Booked orders appear in Orders with source PORTAL.
 * API: POST /pricing/estimate (quote) and POST /merchant/deliveries (booking).
 */
export default function MerchantCreateDeliveryPage() {
  const navigate = useNavigate()
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<DeliveryForm>(EMPTY_FORM)
  const [errors, setErrors] = useState<Errors>({})
  // A new id whenever the details change, so only an unchanged retry is treated as the same booking.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [quote, setQuote] = useState<DeliveryQuote | null>(null)
  const [quoteError, setQuoteError] = useState<string | null>(null)
  const [quoteReload, setQuoteReload] = useState(0)
  const [booking, setBooking] = useState(false)
  const [bookError, setBookError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedMerchantDelivery | null>(null)
  const [copied, setCopied] = useState(false)

  // Fill in the pickup address from the business profile, if the merchant has not typed one.
  useEffect(() => {
    const controller = new AbortController()
    merchantDeliveriesApi
      .businessAddress(controller.signal)
      .then((address) => {
        if (address) setForm((current) => (current.pickupAddress ? current : { ...current, pickupAddress: address }))
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [])

  // Ask the pricing service for a quote when the last step opens.
  useEffect(() => {
    if (step !== 3) return
    let cancelled = false
    merchantDeliveriesApi
      .quote({
        pickupAddress: form.pickupAddress.trim(),
        deliveryAddress: form.dropoffAddress.trim(),
        weightKg: Number(form.weightKg),
        packageSize: form.size,
      })
      .then((result) => {
        if (!cancelled) setQuote(result)
      })
      .catch((error: unknown) => {
        if (!cancelled) setQuoteError(errorText(error))
      })
    return () => {
      cancelled = true
    }
  }, [step, quoteReload, form.pickupAddress, form.dropoffAddress, form.weightKg, form.size])

  const update = (field: keyof DeliveryForm, value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
    setRequestId(crypto.randomUUID())
  }

  const goTo = (next: number) => {
    setQuote(null)
    setQuoteError(null)
    setBookError(null)
    setStep(next)
  }

  const next = (event: FormEvent) => {
    event.preventDefault()
    const found = validateStep(step, form)
    setErrors(found)
    if (Object.keys(found).length === 0) goTo(step + 1)
  }

  const book = async () => {
    setBooking(true)
    setBookError(null)
    try {
      const ref = form.merchantOrderRef.trim()
      const notes = form.notes.trim()
      const result = await merchantDeliveriesApi.create({
        ...(ref ? { merchantOrderRef: ref } : {}),
        pickupAddress: form.pickupAddress.trim(),
        recipientName: form.recipientName.trim(),
        recipientPhone: form.recipientPhone.trim(),
        dropoffAddress: form.dropoffAddress.trim(),
        weightKg: Number(form.weightKg),
        size: form.size,
        ...(notes ? { notes } : {}),
        requestId,
      })
      setCreated(result)
    } catch (error) {
      setBookError(errorText(error))
    } finally {
      setBooking(false)
    }
  }

  const startAgain = () => {
    setForm((current) => ({ ...EMPTY_FORM, pickupAddress: current.pickupAddress }))
    setErrors({})
    setRequestId(crypto.randomUUID())
    setCreated(null)
    setCopied(false)
    goTo(0)
  }

  const copyTracking = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.trackingNumber)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  if (created) {
    return (
      <div className={styles.page}>
        <section className={`${styles.card} ${styles.success}`} aria-labelledby="delivery-booked-title">
          <span className={styles.successIcon} aria-hidden="true">
            <Check size={22} />
          </span>
          <h1 id="delivery-booked-title">Delivery booked</h1>
          <p className={styles.muted}>A dispatcher will assign a courier to pick it up.</p>
          <dl className={styles.summary}>
            <div>
              <dt>Tracking number</dt>
              <dd className={styles.tracking}>
                <code>{created.trackingNumber}</code>
                <button type="button" className={styles.ghost} onClick={() => void copyTracking()}>
                  <Copy size={14} aria-hidden="true" /> {copied ? 'Copied' : 'Copy'}
                </button>
              </dd>
            </div>
            <div>
              <dt>Order reference</dt>
              <dd>{created.merchantOrderRef}</dd>
            </div>
            <div>
              <dt>Delivery fee</dt>
              <dd>{formatLkr(created.deliveryFeeLkr)}</dd>
            </div>
            <div>
              <dt>Estimated delivery</dt>
              <dd>
                {created.estimatedDeliveryDays} day{created.estimatedDeliveryDays === 1 ? '' : 's'}
              </dd>
            </div>
          </dl>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} onClick={startAgain}>
              Create another
            </button>
            <button type="button" className={styles.secondary} onClick={() => navigate('/merchant/orders')}>
              View orders
            </button>
            <button
              type="button"
              className={styles.primary}
              onClick={() => navigate(`/merchant/track/${encodeURIComponent(created.trackingNumber)}`)}
            >
              Track parcel
            </button>
          </div>
        </section>
      </div>
    )
  }

  const field = (
    name: keyof DeliveryForm,
    label: string,
    input: { placeholder?: string; type?: string; maxLength?: number; optional?: boolean; hint?: string } = {},
  ) => (
    <div className={styles.field}>
      <label htmlFor={`delivery-${name}`}>
        {label} {input.optional && <span className={styles.optional}>(optional)</span>}
      </label>
      <input
        id={`delivery-${name}`}
        type={input.type ?? 'text'}
        value={form[name]}
        placeholder={input.placeholder}
        maxLength={input.maxLength}
        aria-invalid={errors[name] ? true : undefined}
        aria-describedby={errors[name] ? `delivery-${name}-error` : undefined}
        onChange={(e) => update(name, e.target.value)}
        {...(input.type === 'number' ? { step: '0.01', min: MIN_WEIGHT_KG, max: MAX_WEIGHT_KG } : {})}
      />
      {input.hint && !errors[name] && <p className={styles.muted}>{input.hint}</p>}
      {errors[name] && (
        <p id={`delivery-${name}-error`} className={styles.fieldError}>
          {errors[name]}
        </p>
      )}
    </div>
  )

  const sizeLabel = SIZES.find((size) => size.value === form.size)?.label

  return (
    <div className={styles.page}>
      <header className={styles.heading}>
        <h1>Create delivery</h1>
        <p>Book a courier pickup for one of your orders.</p>
      </header>

      <ol className={styles.stepper} aria-label="Steps">
        {STEPS.map(({ title, icon: Icon }, index) => (
          <li
            key={title}
            className={index === step ? styles.current : index < step ? styles.done : undefined}
            aria-current={index === step ? 'step' : undefined}
          >
            <span className={styles.stepIcon} aria-hidden="true">
              {index < step ? <Check size={14} /> : <Icon size={14} />}
            </span>
            <span>{title}</span>
          </li>
        ))}
      </ol>

      <form className={styles.card} onSubmit={step < 3 ? next : (e) => e.preventDefault()} noValidate>
        <h2>{STEPS[step].title}</h2>

        {step === 0 && (
          <>
            {field('pickupAddress', 'Pickup address', {
              placeholder: 'e.g. 12 Galle Road, Colombo 03',
              maxLength: 300,
              hint: 'Where the courier collects the parcel. We fill in your business address when it is saved.',
            })}
            {field('merchantOrderRef', 'Your order number', {
              placeholder: 'e.g. ORDER-1001',
              maxLength: 64,
              optional: true,
              hint: 'Leave it empty and SwiftDrop numbers it for you (WEB-1001, WEB-1002, …).',
            })}
          </>
        )}

        {step === 1 && (
          <>
            {field('recipientName', 'Recipient name', { placeholder: 'e.g. Nimal Perera', maxLength: 120 })}
            {field('recipientPhone', 'Recipient phone', { placeholder: '+94 77 123 4567', type: 'tel', maxLength: 20 })}
            {field('dropoffAddress', 'Delivery address', { placeholder: 'e.g. 45 Peradeniya Road, Kandy', maxLength: 300 })}
          </>
        )}

        {step === 2 && (
          <>
            <fieldset className={styles.sizes}>
              <legend>Package size</legend>
              {SIZES.map((size) => (
                <label key={size.value} className={form.size === size.value ? styles.sizeSelected : undefined}>
                  <input
                    type="radio"
                    name="size"
                    value={size.value}
                    checked={form.size === size.value}
                    onChange={() => update('size', size.value)}
                  />
                  <strong>{size.label}</strong>
                  <span>{size.hint}</span>
                </label>
              ))}
            </fieldset>
            {field('weightKg', 'Weight (kg)', { type: 'number', placeholder: 'e.g. 1.5' })}
            <div className={styles.field}>
              <label htmlFor="delivery-notes">
                Notes for the courier <span className={styles.optional}>(optional)</span>
              </label>
              <textarea
                id="delivery-notes"
                rows={3}
                maxLength={500}
                value={form.notes}
                placeholder="e.g. Call before arriving"
                onChange={(e) => update('notes', e.target.value)}
              />
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <dl className={styles.summary}>
              <div>
                <dt>Pickup</dt>
                <dd>{form.pickupAddress}</dd>
              </div>
              <div>
                <dt>Recipient</dt>
                <dd>
                  {form.recipientName} · {form.recipientPhone}
                </dd>
              </div>
              <div>
                <dt>Deliver to</dt>
                <dd>{form.dropoffAddress}</dd>
              </div>
              <div>
                <dt>Parcel</dt>
                <dd>
                  {sizeLabel} · {Number(form.weightKg)} kg
                </dd>
              </div>
              {form.merchantOrderRef.trim() && (
                <div>
                  <dt>Your order number</dt>
                  <dd>{form.merchantOrderRef.trim()}</dd>
                </div>
              )}
            </dl>

            <div className={styles.quote} aria-live="polite">
              {!quote && !quoteError && <p className={styles.muted}>Getting your quote…</p>}
              {quoteError && (
                <p className={styles.error} role="alert">
                  {quoteError}{' '}
                  <button
                    type="button"
                    className={styles.link}
                    onClick={() => {
                      setQuoteError(null)
                      setQuoteReload((n) => n + 1)
                    }}
                  >
                    Try again
                  </button>
                </p>
              )}
              {quote && (
                <>
                  <div className={styles.quoteRow}>
                    <span>Base fee ({ZONE_LABELS[quote.zoneCategory]})</span>
                    <span>{formatLkr(quote.baseFee)}</span>
                  </div>
                  <div className={styles.quoteRow}>
                    <span>Weight surcharge</span>
                    <span>{formatLkr(quote.weightSurcharge)}</span>
                  </div>
                  {quote.sizeMultiplier !== 1 && (
                    <div className={styles.quoteRow}>
                      <span>Size ({sizeLabel})</span>
                      <span>× {quote.sizeMultiplier}</span>
                    </div>
                  )}
                  <div className={`${styles.quoteRow} ${styles.quoteTotal}`}>
                    <span>Total</span>
                    <span>{formatLkr(quote.totalCostLkr)}</span>
                  </div>
                  <p className={styles.muted}>
                    Estimated delivery in {quote.estimatedDays} day{quote.estimatedDays === 1 ? '' : 's'}.
                  </p>
                </>
              )}
            </div>

            {bookError && (
              <p className={styles.error} role="alert">
                {bookError}
              </p>
            )}
          </>
        )}

        <div className={styles.actions}>
          {step > 0 ? (
            <button type="button" className={styles.secondary} onClick={() => goTo(step - 1)} disabled={booking}>
              <ArrowLeft size={16} aria-hidden="true" /> Back
            </button>
          ) : (
            <button type="button" className={styles.secondary} onClick={() => navigate('/merchant/dashboard')}>
              Cancel
            </button>
          )}
          {step < 3 ? (
            <button type="submit" className={styles.primary}>
              {step === 2 ? 'Get quote' : 'Next'} <ArrowRight size={16} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className={styles.primary} onClick={() => void book()} disabled={!quote || booking}>
              {booking ? 'Booking…' : 'Confirm and book'}
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
