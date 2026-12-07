import { Injectable } from '@nestjs/common';
import { OutboxWriter } from '../../../infrastructure/outbox/outbox.writer.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import {
  ParcelStatus,
  type PackageSize,
} from '../../../generated/prisma/enums.js';

/** Order source shown on the merchant dashboard (merchant-dashboard.repository.ts). */
export type MerchantOrderSource = 'API' | 'PORTAL';

const FIRST_HISTORY_NOTE: Record<MerchantOrderSource, string> = {
  API: 'Order received through the merchant API.',
  PORTAL: 'Order created by the merchant in the SwiftDrop portal.',
};

export interface NewApiOrder {
  source: MerchantOrderSource;
  merchantUserId: string;
  merchantOrderRef: string;
  trackingNumber: string;
  businessName: string;
  recipientName: string;
  recipientPhone: string;
  pickupAddress: string;
  dropoffAddress: string;
  weightKg: number;
  size: PackageSize;
  notes?: string;
  costLkr: number;
}

export interface StoredIdempotentResponse {
  requestHash: string;
  responseStatus: number;
  responseBody: unknown;
}

export interface IdempotencyRecord {
  key: string;
  requestHash: string;
  responseStatus: number;
}

export interface ApiOrderRecord {
  id: string;
  reference: string;
  trackingNumber: string;
  createdAt: Date;
  updatedAt: Date;
  parcel: {
    status: ParcelStatus;
    costLkr: { toString(): string };
    updatedAt: Date;
  } | null;
}

const ORDER_VIEW_SELECT = {
  id: true,
  reference: true,
  trackingNumber: true,
  createdAt: true,
  updatedAt: true,
  parcel: { select: { status: true, costLkr: true, updatedAt: true } },
} as const;

@Injectable()
export class MerchantApiOrdersRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
  ) {}

  async findIdempotentResponse(
    merchantUserId: string,
    key: string,
  ): Promise<StoredIdempotentResponse | null> {
    return this.prisma.merchantApiIdempotencyKey.findUnique({
      where: { merchantUserId_key: { merchantUserId, key } },
      select: { requestHash: true, responseStatus: true, responseBody: true },
    });
  }

  /** Removes this merchant's stored idempotent responses created before `before`. */
  async deleteIdempotencyKeysOlderThan(
    merchantUserId: string,
    before: Date,
  ): Promise<number> {
    const { count } = await this.prisma.merchantApiIdempotencyKey.deleteMany({
      where: { merchantUserId, createdAt: { lt: before } },
    });
    return count;
  }

  /** Sender name for a merchant: the business name, or the account name when it is empty. */
  async findSenderName(merchantUserId: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { id: merchantUserId },
      select: {
        fullName: true,
        merchantProfile: { select: { businessName: true } },
      },
    });
    return user?.merchantProfile?.businessName.trim() || user?.fullName || '';
  }

  /** The highest number used in this merchant's WEB-<number> references, or 0. */
  async findLastPortalReferenceNumber(merchantUserId: string): Promise<number> {
    const orders = await this.prisma.merchantOrder.findMany({
      where: { merchantUserId, reference: { startsWith: 'WEB-' } },
      select: { reference: true },
    });
    return orders.reduce((highest, { reference }) => {
      const match = /^WEB-(\d{1,9})$/.exec(reference);
      return match ? Math.max(highest, Number(match[1])) : highest;
    }, 0);
  }

  findOrderByReference(
    merchantUserId: string,
    reference: string,
  ): Promise<ApiOrderRecord | null> {
    return this.prisma.merchantOrder.findUnique({
      where: { merchantUserId_reference: { merchantUserId, reference } },
      select: ORDER_VIEW_SELECT,
    });
  }

  /** The order with this ID, only if it belongs to this merchant. */
  async findOrderById(
    merchantUserId: string,
    orderId: string,
  ): Promise<ApiOrderRecord | null> {
    const order = await this.prisma.merchantOrder.findUnique({
      where: { id: orderId },
      select: { ...ORDER_VIEW_SELECT, merchantUserId: true },
    });
    if (!order || order.merchantUserId !== merchantUserId) {
      return null;
    }
    return {
      id: order.id,
      reference: order.reference,
      trackingNumber: order.trackingNumber,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      parcel: order.parcel,
    };
  }

  /**
   * Creates the merchant order and its parcel in one transaction (ADR 0003),
   * with the parcel's first history row and its parcel.created outbox event.
   * `buildResponse` runs inside the transaction so the stored idempotent
   * response describes exactly what was committed.
   */
  async createOrderWithParcel<T extends object>(
    order: NewApiOrder,
    idempotency: IdempotencyRecord | null,
    buildResponse: (created: { orderId: string; createdAt: Date }) => T,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const merchantOrder = await tx.merchantOrder.create({
        data: {
          merchantUserId: order.merchantUserId,
          reference: order.merchantOrderRef,
          trackingNumber: order.trackingNumber,
          recipientName: order.recipientName,
          destination: order.dropoffAddress,
          source: order.source,
        },
      });

      const parcel = await tx.parcel.create({
        data: {
          trackingNumber: order.trackingNumber,
          customerId: order.merchantUserId,
          merchantOrderId: merchantOrder.id,
          senderName: order.businessName,
          senderAddress: order.pickupAddress,
          recipientName: order.recipientName,
          recipientAddress: order.dropoffAddress,
          recipientPhone: order.recipientPhone,
          deliveryInstructions: order.notes ?? null,
          packageSize: order.size,
          weightKg: order.weightKg,
          costLkr: order.costLkr,
          status: ParcelStatus.CREATED,
          statusHistory: {
            create: {
              status: ParcelStatus.CREATED,
              note: FIRST_HISTORY_NOTE[order.source],
            },
          },
        },
      });

      await this.outbox.recordParcelCreated(tx, {
        parcel,
        status: ParcelStatus.CREATED,
      });

      const response = buildResponse({
        orderId: merchantOrder.id,
        createdAt: merchantOrder.createdAt,
      });

      if (idempotency) {
        await tx.merchantApiIdempotencyKey.create({
          data: {
            merchantUserId: order.merchantUserId,
            key: idempotency.key,
            requestHash: idempotency.requestHash,
            responseStatus: idempotency.responseStatus,
            responseBody: response,
          },
        });
      }

      return response;
    });
  }
}
