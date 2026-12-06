import type {
  BuyerTrackingResponse,
  CustomerTrackingResponse,
  DeliveryHistoryItem,
  ParcelReadRecord,
  PublicTrackingResponse,
} from './parcel.types.js';

/** Explicit allowlist: never spread storage records or status-history events. */
export function projectPublicTracking(
  parcel: Pick<
    ParcelReadRecord,
    'trackingNumber' | 'status' | 'updatedAt' | 'history'
  > &
    Partial<
      Pick<
        PublicTrackingResponse,
        | 'orderRef'
        | 'recipientName'
        | 'destination'
        | 'packageSize'
        | 'weightKg'
      >
    >,
): PublicTrackingResponse {
  return {
    trackingNumber: parcel.trackingNumber,
    status: parcel.status,
    ...(parcel.updatedAt === undefined ? {} : { updatedAt: parcel.updatedAt }),
    ...(parcel.orderRef === undefined ? {} : { orderRef: parcel.orderRef }),
    ...(parcel.recipientName === undefined
      ? {}
      : { recipientName: parcel.recipientName }),
    ...(parcel.destination === undefined
      ? {}
      : { destination: parcel.destination }),
    ...(parcel.packageSize === undefined
      ? {}
      : { packageSize: parcel.packageSize }),
    ...(parcel.weightKg === undefined ? {} : { weightKg: parcel.weightKg }),
    history: parcel.history.map((event) => ({
      status: event.status,
      occurredAt: event.occurredAt,
    })),
  };
}

export function projectBuyerTracking(
  parcel: PublicTrackingResponse,
): BuyerTrackingResponse {
  const publicTracking = projectPublicTracking(parcel);
  return {
    status: publicTracking.status,
    ...(publicTracking.updatedAt === undefined
      ? {}
      : { updatedAt: publicTracking.updatedAt }),
    ...(publicTracking.orderRef === undefined
      ? {}
      : { orderRef: publicTracking.orderRef }),
    ...(publicTracking.recipientName === undefined
      ? {}
      : { recipientName: publicTracking.recipientName }),
    ...(publicTracking.destination === undefined
      ? {}
      : { destination: publicTracking.destination }),
    ...(publicTracking.packageSize === undefined
      ? {}
      : { packageSize: publicTracking.packageSize }),
    ...(publicTracking.weightKg === undefined
      ? {}
      : { weightKg: publicTracking.weightKg }),
    history: publicTracking.history,
  };
}

export function projectCustomerTracking(
  parcel: ParcelReadRecord,
): CustomerTrackingResponse {
  return {
    ...projectPublicTracking(parcel),
    id: parcel.id,
    createdAt: parcel.createdAt,
    ...(parcel.deliveredAt === undefined
      ? {}
      : { deliveredAt: parcel.deliveredAt }),
    ...(parcel.origin === undefined ? {} : { origin: parcel.origin }),
    ...(parcel.destination === undefined
      ? {}
      : { destination: parcel.destination }),
  };
}

export function projectDeliveryHistory(
  parcel: ParcelReadRecord,
): DeliveryHistoryItem {
  return {
    id: parcel.id,
    trackingNumber: parcel.trackingNumber,
    status: parcel.status,
    createdAt: parcel.createdAt,
    ...(parcel.deliveredAt === undefined
      ? {}
      : { deliveredAt: parcel.deliveredAt }),
    ...(parcel.destination === undefined
      ? {}
      : { destination: parcel.destination }),
  };
}
