import { apiRequest } from '../../../api/client'

export type PackageSize = 'SMALL' | 'MEDIUM' | 'LARGE'

/** What the Create delivery page sends. Same fields as the merchant API. */
export interface NewMerchantDelivery {
  readonly merchantOrderRef?: string
  readonly pickupAddress: string
  readonly recipientName: string
  readonly recipientPhone: string
  readonly dropoffAddress: string
  readonly weightKg: number
  readonly size: PackageSize
  readonly notes?: string
  /** Made once per form so a retry or double click books only once. */
  readonly requestId: string
}

export interface CreatedMerchantDelivery {
  readonly orderId: string
  readonly merchantOrderRef: string
  readonly trackingNumber: string
  readonly status: string
  readonly deliveryFeeLkr: number
  readonly estimatedDeliveryDays: number
  readonly createdAt: string
}

/** Fee quote from the pricing service (POST /pricing/estimate). */
export interface DeliveryQuote {
  readonly baseFee: number
  readonly weightSurcharge: number
  readonly sizeMultiplier: number
  readonly totalCostLkr: number
  readonly estimatedDays: number
  readonly zoneCategory: 'LOCAL_COLOMBO' | 'WESTERN_PROVINCE' | 'ISLAND_WIDE'
}

interface MerchantSettingsSummary {
  readonly businessProfile: { readonly businessAddress: string | null } | null
}

/** API: /merchant/deliveries (apps/api merchant-integration). */
export const merchantDeliveriesApi = {
  quote: (input: {
    pickupAddress: string
    deliveryAddress: string
    weightKg: number
    packageSize: PackageSize
  }): Promise<DeliveryQuote> => apiRequest('/pricing/estimate', { method: 'POST', body: input }),

  create: (delivery: NewMerchantDelivery): Promise<CreatedMerchantDelivery> =>
    apiRequest('/merchant/deliveries', { method: 'POST', body: delivery }),

  /** The merchant's business address, used to fill in the pickup address. */
  businessAddress: async (signal?: AbortSignal): Promise<string> => {
    const settings = await apiRequest<MerchantSettingsSummary>('/merchant/settings', { signal })
    return settings.businessProfile?.businessAddress ?? ''
  },
}
