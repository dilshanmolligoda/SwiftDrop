import type { PackageSize } from '../context/CustomerDeliveryContext'

export type CreateDeliveryField =
  | 'recipientName'
  | 'pickupAddress'
  | 'destinationAddress'
  | 'recipientPhone'
  | 'packageSize'
  | 'weight'

export type CreateDeliveryValues = Record<CreateDeliveryField, string>
export type CreateDeliveryErrors = Partial<Record<CreateDeliveryField, string>>

const PACKAGE_SIZES: readonly PackageSize[] = ['SMALL', 'MEDIUM', 'LARGE']

export function validateCreateDeliveryField(field: CreateDeliveryField, value: string): string {
  const trimmed = value.trim()

  switch (field) {
    case 'recipientName': {
      const characterCount = Array.from(trimmed).length
      if (!trimmed) return 'Recipient name is required.'
      if (characterCount < 2) return 'Recipient name must be at least 2 characters.'
      if (characterCount > 100) return 'Recipient name must be 100 characters or fewer.'
      if (!/\p{L}/u.test(trimmed)) return 'Recipient name must include at least one letter.'
      if ([...trimmed].some((character) => {
        const code = character.charCodeAt(0)
        return code < 32 || code === 127
      })) return 'Enter a valid recipient name.'
      return ''
    }
    case 'pickupAddress':
    case 'destinationAddress': {
      const label = field === 'pickupAddress' ? 'Pickup address' : 'Delivery destination address'
      if (!trimmed) return `${label} is required.`
      if (trimmed.length < 5) return `${label} must be at least 5 characters.`
      if (trimmed.length > 250) return `${label} must be 250 characters or fewer.`
      if (!/\p{L}/u.test(trimmed)) return `${label} must include meaningful address text.`
      return ''
    }
    case 'recipientPhone': {
      if (!trimmed) return 'Contact phone is required.'
      const cleaned = trimmed.replace(/[\s-]/g, '')
      return /^(?:\+94|0)7[0-9]{8}$/.test(cleaned)
        ? ''
        : 'Enter a valid Sri Lankan mobile number, such as +94 77 123 4567 or 0771234567.'
    }
    case 'packageSize':
      return PACKAGE_SIZES.includes(value as PackageSize) ? '' : 'Select a supported package size.'
    case 'weight': {
      if (!trimmed) return 'Weight is required.'
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
        return 'Enter a valid weight.'
      }
      const weight = Number(trimmed)
      if (!Number.isFinite(weight)) return 'Enter a valid weight.'
      if (weight <= 0 || weight < 0.1) return 'Weight must be at least 0.1 kg.'
      if (weight > 999.99) return 'Weight must be 999.99 kg or less.'
      return ''
    }
  }
}

export function validateCreateDelivery(values: CreateDeliveryValues): CreateDeliveryErrors {
  const errors: CreateDeliveryErrors = {}
  for (const field of Object.keys(values) as CreateDeliveryField[]) {
    const error = validateCreateDeliveryField(field, values[field])
    if (error) errors[field] = error
  }
  return errors
}
