import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { env } from '../../../lib/env'
import { useCustomerDeliveries } from '../context/useCustomerDeliveries'
import { useCustomerProfile } from '../context/useCustomerProfile'
import type { PackageSize } from '../context/CustomerDeliveryContext'
import {
  validateCreateDelivery,
  validateCreateDeliveryField,
  type CreateDeliveryErrors,
  type CreateDeliveryValues,
} from './createDeliveryValidation'
import './CreateDeliveryModal.css'

export const CreateDeliveryModal: React.FC = () => {
  const { isCreateModalOpen, closeCreateModal, createDelivery } = useCustomerDeliveries()
  const { profile } = useCustomerProfile()

  const [newRecipientName, setNewRecipientName] = useState('')
  const [newPickupAddress, setNewPickupAddress] = useState('')
  const [newRecipientAddress, setNewRecipientAddress] = useState('')
  const [newRecipientPhone, setNewRecipientPhone] = useState('')
  const [newPackageSize, setNewPackageSize] = useState<PackageSize>('MEDIUM')
  const [newWeight, setNewWeight] = useState('1.5')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [errors, setErrors] = useState<CreateDeliveryErrors>({})
  const [hasSubmitted, setHasSubmitted] = useState(false)
  const parsedWeight = Number(newWeight)
  const isWeightValid = Number.isFinite(parsedWeight) && parsedWeight >= 0.1 && parsedWeight <= 999.99
  const formValues: CreateDeliveryValues = {
    recipientName: newRecipientName,
    pickupAddress: newPickupAddress,
    destinationAddress: newRecipientAddress,
    recipientPhone: newRecipientPhone,
    packageSize: newPackageSize,
    weight: newWeight,
  }
  const validationErrors = validateCreateDelivery(formValues)
  const isFormValid = Object.keys(validationErrors).length === 0

  const updateField = (field: keyof CreateDeliveryErrors, value: string, update: () => void): void => {
    update()
    if (hasSubmitted) {
      setErrors((current) => {
        const next = { ...current }
        const message = validateCreateDeliveryField(field, value)
        if (message) next[field] = message
        else delete next[field]
        return next
      })
    }
  }

  // Pricing Estimator State
  const [estimatedPrice, setEstimatedPrice] = useState<{
    totalCostLkr: number
    baseFee: number
    weightSurcharge: number
    estimatedDays: number
    zoneCategory: string
  } | null>(null)

  // Query live pricing engine whenever destination address, size, or weight changes
  useEffect(() => {
    if (!isCreateModalOpen) return
    if (!isFormValid || !isWeightValid) return
    const weight = parsedWeight
    let active = true

    const fetchEstimate = async (): Promise<void> => {
      try {
        const res = await fetch(`${env.apiBaseUrl}/pricing/estimate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pickupAddress: newPickupAddress.trim(),
            deliveryAddress: newRecipientAddress.trim(),
            weightKg: weight,
            packageSize: newPackageSize,
          }),
        })
        if (res.ok && active) {
          const data = (await res.json()) as {
            totalCostLkr: number
            baseFee: number
            weightSurcharge: number
            estimatedDays: number
            zoneCategory: string
          }
          setEstimatedPrice(data)
          return
        }
      } catch {
        // Fallback calculation matching backend pricing engine
      }

      if (active) {
        const isLocalColombo = /colombo\s*(0?[1-9]|1[0-5])/i.test(newRecipientAddress || 'Colombo 01')
        const isWesternProvince = /(gampaha|kalutara|dehiwala|nugegoda|maharagama)/i.test(newRecipientAddress)
        let baseFee = 650
        let estimatedDays = 2
        let zoneCategory = 'OUTSTATION'
        if (isLocalColombo) {
          baseFee = 350
          estimatedDays = 1
          zoneCategory = 'LOCAL_COLOMBO'
        } else if (isWesternProvince) {
          baseFee = 450
          estimatedDays = 1
          zoneCategory = 'WESTERN_PROVINCE'
        }
        const extraKg = Math.max(0, Math.ceil(weight - 1.0))
        const weightSurcharge = extraKg * 100
        let sizeMultiplier = 1.0
        if (newPackageSize === 'MEDIUM') sizeMultiplier = 1.2
        if (newPackageSize === 'LARGE') sizeMultiplier = 1.5
        const totalCostLkr = Math.round((baseFee + weightSurcharge) * sizeMultiplier)
        setEstimatedPrice({
          baseFee,
          weightSurcharge,
          estimatedDays,
          zoneCategory,
          totalCostLkr,
        })
      }
    }

    void fetchEstimate()
    return () => {
      active = false
    }
  }, [isCreateModalOpen, newPickupAddress, newRecipientAddress, newPackageSize, parsedWeight, isFormValid, isWeightValid])

  useEffect(() => {
    if (!isCreateModalOpen) return
    // oxlint-disable-next-line react/set-state-in-effect
    setErrors({})
    // oxlint-disable-next-line react/set-state-in-effect
    setHasSubmitted(false)
    return () => {
      // oxlint-disable-next-line react/set-state-in-effect
      setNewPickupAddress('')
    }
  }, [isCreateModalOpen])

  if (!isCreateModalOpen) return null

  const handleCreateDeliverySubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setHasSubmitted(true)
    setErrors(validationErrors)
    if (!isFormValid || isSubmitting) return

    setIsSubmitting(true)
    try {
      await createDelivery({
        senderName: profile.fullName || 'Jane Doe',
        senderAddress: newPickupAddress.trim(),
        recipientName: newRecipientName.trim(),
        recipientAddress: newRecipientAddress.trim(),
        recipientPhone: newRecipientPhone.trim(),
        packageSize: newPackageSize,
        weightKg: Number(newWeight),
        costLkr: estimatedPrice?.totalCostLkr,
      })

      closeCreateModal()
      setNewRecipientName('')
      setNewPickupAddress('')
      setNewRecipientAddress('')
      setNewRecipientPhone('')
      setNewPackageSize('MEDIUM')
      setNewWeight('1.5')
      setErrors({})
      setHasSubmitted(false)
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={closeCreateModal}>
      <div
        className="modal-card create-delivery-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-delivery-title"
      >
        <div className="modal-header">
          <div>
            <h3 id="create-delivery-title" className="modal-title">
              Create Delivery Request
            </h3>
            <p className="modal-subtitle">Schedule a pickup and book instant courier dispatch</p>
          </div>
          <button
            type="button"
            className="modal-close-btn"
            onClick={closeCreateModal}
            aria-label="Close dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleCreateDeliverySubmit} className="modal-form create-delivery-form" noValidate>
          <div className="modal-form-group">
            <label htmlFor="create-recipient-name" className="modal-label">
              Recipient Name
            </label>
            <input
              id="create-recipient-name"
              type="text"
              required
              maxLength={100}
              value={newRecipientName}
              onChange={(e) => updateField('recipientName', e.target.value, () => setNewRecipientName(e.target.value))}
              placeholder="e.g. Sunil Perera"
              className={`modal-input${errors.recipientName ? ' create-delivery-input--error' : ''}`}
              aria-invalid={Boolean(errors.recipientName)}
              aria-describedby={errors.recipientName ? 'create-recipient-name-error' : undefined}
            />
            {errors.recipientName && <p className="create-delivery-error" id="create-recipient-name-error" role="alert">{errors.recipientName}</p>}
          </div>

          <div className="modal-form-group">
            <label htmlFor="create-pickup-address" className="modal-label">
              Pickup Address
            </label>
            <input
              id="create-pickup-address"
              type="text"
              required
              maxLength={250}
              value={newPickupAddress}
              onChange={(e) => updateField('pickupAddress', e.target.value, () => setNewPickupAddress(e.target.value))}
              placeholder="Street, City, Postal Code"
              className={`modal-input${errors.pickupAddress ? ' create-delivery-input--error' : ''}`}
              aria-invalid={Boolean(errors.pickupAddress)}
              aria-describedby={errors.pickupAddress ? 'create-pickup-address-error' : undefined}
            />
            {errors.pickupAddress && <p className="create-delivery-error" id="create-pickup-address-error" role="alert">{errors.pickupAddress}</p>}
          </div>

          <div className="modal-form-group">
            <label htmlFor="create-recipient-address" className="modal-label">
              Delivery Destination Address
            </label>
            <input
              id="create-recipient-address"
              type="text"
              required
              maxLength={250}
              value={newRecipientAddress}
              onChange={(e) => updateField('destinationAddress', e.target.value, () => setNewRecipientAddress(e.target.value))}
              placeholder="Street, City, Postal Code"
              className={`modal-input${errors.destinationAddress ? ' create-delivery-input--error' : ''}`}
              aria-invalid={Boolean(errors.destinationAddress)}
              aria-describedby={errors.destinationAddress ? 'create-destination-address-error' : undefined}
            />
            {errors.destinationAddress && <p className="create-delivery-error" id="create-destination-address-error" role="alert">{errors.destinationAddress}</p>}
          </div>

          <div className="create-delivery-form-row">
            <div className="modal-form-group">
              <label htmlFor="create-recipient-phone" className="modal-label">
                Contact Phone
              </label>
              <input
                id="create-recipient-phone"
                type="tel"
                required
                value={newRecipientPhone}
                onChange={(e) => updateField('recipientPhone', e.target.value, () => setNewRecipientPhone(e.target.value))}
                placeholder="+94 77 123 4567"
                className={`modal-input${errors.recipientPhone ? ' create-delivery-input--error' : ''}`}
                aria-invalid={Boolean(errors.recipientPhone)}
                aria-describedby={errors.recipientPhone ? 'create-recipient-phone-error' : undefined}
              />
              {errors.recipientPhone && <p className="create-delivery-error" id="create-recipient-phone-error" role="alert">{errors.recipientPhone}</p>}
            </div>

            <div className="modal-form-group">
                <label htmlFor="create-package-size" className="modal-label">
                  Package Size
                </label>
                <select
                  id="create-package-size"
                  required
                  value={newPackageSize}
                  onChange={(e) => updateField('packageSize', e.target.value, () => setNewPackageSize(e.target.value as PackageSize))}
                  className={`modal-input${errors.packageSize ? ' create-delivery-input--error' : ''}`}
                  aria-invalid={Boolean(errors.packageSize)}
                  aria-describedby={errors.packageSize ? 'create-package-size-error' : undefined}
                >
                  <option value="SMALL">Small (under 1 kg)</option>
                  <option value="MEDIUM">Medium (1 - 5 kg)</option>
                  <option value="LARGE">Large (5+ kg)</option>
                </select>
                {errors.packageSize && <p className="create-delivery-error" id="create-package-size-error" role="alert">{errors.packageSize}</p>}
            </div>

            <div className="modal-form-group">
                <label htmlFor="create-package-weight" className="modal-label">
                  Weight (kg)
                </label>
                <input
                  id="create-package-weight"
                  type="number"
                  step="any"
                  min="0.1"
                  max="999.99"
                  required
                  value={newWeight}
                  onChange={(e) => updateField('weight', e.target.value, () => setNewWeight(e.target.value))}
                  className={`modal-input${errors.weight ? ' create-delivery-input--error' : ''}`}
                  aria-invalid={Boolean(errors.weight)}
                  aria-describedby={errors.weight ? 'create-package-weight-error' : undefined}
                />
                {errors.weight && <p className="create-delivery-error" id="create-package-weight-error" role="alert">{errors.weight}</p>}
            </div>
          </div>

          {estimatedPrice && isFormValid && isWeightValid && (
            <div className="modal-estimate-box">
              <div className="modal-estimate-main">
                <span className="modal-estimate-label">Estimated Delivery Fee</span>
                <span className="modal-estimate-price">
                  LKR {estimatedPrice.totalCostLkr.toLocaleString()}
                </span>
              </div>
              <div className="modal-estimate-meta">
                <span>
                  {estimatedPrice.zoneCategory === 'LOCAL_COLOMBO'
                    ? 'Local Colombo'
                    : estimatedPrice.zoneCategory === 'WESTERN_PROVINCE'
                      ? 'Western Province'
                      : 'Outstation'}{' '}
                  • {estimatedPrice.estimatedDays} business day
                  {estimatedPrice.estimatedDays > 1 ? 's' : ''} delivery
                </span>
                <span className="modal-estimate-tag">Instant Quote</span>
              </div>
            </div>
          )}

          <div className="modal-footer">
            <button
              type="button"
              onClick={closeCreateModal}
              className="modal-btn-secondary"
              disabled={isSubmitting}
            >
              Cancel
            </button>
            <button type="submit" className="modal-btn-primary" disabled={isSubmitting}>
              {isSubmitting ? 'Booking...' : 'Book Delivery'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default CreateDeliveryModal

