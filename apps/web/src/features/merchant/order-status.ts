export const MERCHANT_ORDER_STATUS_OPTIONS = [
  { value: 'AWAITING_PICKUP', label: 'Awaiting Pickup' },
  { value: 'PICKED_UP', label: 'Picked Up' },
  { value: 'OUT_FOR_DELIVERY', label: 'Out For Delivery' },
  { value: 'IN_TRANSIT', label: 'In Transit' },
  { value: 'DELIVERED', label: 'Delivered' },
  { value: 'DELIVERY_FAILED', label: 'Delivery Failed' },
] as const

export type MerchantOrderStatus =
  (typeof MERCHANT_ORDER_STATUS_OPTIONS)[number]['value']

export const MERCHANT_ORDER_STATUS_LABELS: Record<MerchantOrderStatus, string> = {
  AWAITING_PICKUP: 'Awaiting Pickup',
  PICKED_UP: 'Picked Up',
  OUT_FOR_DELIVERY: 'Out For Delivery',
  IN_TRANSIT: 'In Transit',
  DELIVERED: 'Delivered',
  DELIVERY_FAILED: 'Delivery Failed',
}

export const MERCHANT_DELIVERY_TIMELINE_STATUSES = [
  'AWAITING_PICKUP',
  'PICKED_UP',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const satisfies readonly MerchantOrderStatus[]
