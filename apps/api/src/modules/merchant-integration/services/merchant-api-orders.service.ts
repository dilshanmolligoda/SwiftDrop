import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ParcelStatus } from '../../../generated/prisma/enums.js';
import { generateParcelTrackingNumber } from '../../parcels/parcel-tracking-number.js';
import { PricingService } from '../../pricing/pricing.service.js';
import type {
  CreateMerchantApiOrderDto,
  CreateMerchantDeliveryDto,
  MerchantDeliveryFields,
} from '../dto/create-merchant-api-order.dto.js';
import {
  MerchantApiOrdersRepository,
  type ApiOrderRecord,
  type MerchantOrderSource,
} from '../repositories/merchant-api-orders.repository.js';
import type { ApiKeyPrincipal } from './api-keys.service.js';

/** What the merchant's system receives after creating an order. */
export interface CreatedMerchantApiOrder {
  orderId: string;
  merchantOrderRef: string;
  trackingNumber: string;
  status: ParcelStatus;
  deliveryFeeLkr: number;
  estimatedDeliveryDays: number;
  createdAt: string;
}

export interface MerchantApiOrderView {
  orderId: string;
  merchantOrderRef: string;
  trackingNumber: string;
  status: ParcelStatus | null;
  deliveryFeeLkr: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateOrderResult {
  statusCode: number;
  body: CreatedMerchantApiOrder;
  /** True when this is a stored answer to an earlier request with the same Idempotency-Key. */
  replayed: boolean;
}

/** Printable ASCII, like the IETF Idempotency-Key draft and Stripe use. */
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{1,255}$/;

const MAX_TRACKING_NUMBER_RETRIES = 3;

/**
 * How long an Idempotency-Key is remembered. A retry within this time gets the
 * first answer; after it the key is forgotten and its row deleted, so the
 * table does not grow forever (Stripe uses the same 24 hours).
 */
export const IDEMPOTENCY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REFERENCE_RETRIES = 3;

/** Portal references start here, so the first one is WEB-1001. */
const FIRST_PORTAL_REFERENCE = 1001;

/** Who is booking, and through which channel. */
interface OrderOwner {
  merchantUserId: string;
  senderName: string;
  source: MerchantOrderSource;
  /** For the log line only. */
  via: string;
}

@Injectable()
export class MerchantApiOrdersService {
  private readonly logger = new Logger(MerchantApiOrdersService.name);

  constructor(
    private readonly repository: MerchantApiOrdersRepository,
    private readonly pricing: PricingService,
  ) {}

  /**
   * Books a delivery for the merchant behind the API key.
   * - Same Idempotency-Key + same body → the first response again (no duplicate).
   * - Same Idempotency-Key + different body → 422.
   * - merchantOrderRef already used (without a matching key) → 409.
   */
  async createOrder(
    merchant: ApiKeyPrincipal,
    dto: CreateMerchantApiOrderDto,
    rawIdempotencyKey: string | undefined,
  ): Promise<CreateOrderResult> {
    return this.place(
      {
        merchantUserId: merchant.merchantUserId,
        senderName: merchant.businessName,
        source: 'API',
        via: `the merchant API (key ${merchant.keyPrefix}…)`,
      },
      dto,
      dto.merchantOrderRef,
      parseIdempotencyKey(rawIdempotencyKey),
      hashRequest(dto),
    );
  }

  /**
   * Books a delivery from the portal's Create delivery page, with the same
   * rules as the API. `requestId` works like an Idempotency-Key. When no
   * reference is given the next free WEB-<number> is used (WEB-1001, WEB-1002…).
   */
  async createPortalDelivery(
    merchantUserId: string,
    dto: CreateMerchantDeliveryDto,
  ): Promise<CreateOrderResult> {
    const givenRef = dto.merchantOrderRef || undefined;
    const owner: OrderOwner = {
      merchantUserId,
      senderName: await this.repository.findSenderName(merchantUserId),
      source: 'PORTAL',
      via: 'the merchant portal',
    };
    // Hash what the merchant typed, so a retry with a made-up reference still matches.
    const requestHash = hashRequest({
      ...dto,
      merchantOrderRef: givenRef ?? '',
    });
    const idempotencyKey = dto.requestId ?? null;

    if (givenRef) {
      return this.place(owner, dto, givenRef, idempotencyKey, requestHash);
    }
    for (let attempt = 1; ; attempt++) {
      const last =
        await this.repository.findLastPortalReferenceNumber(merchantUserId);
      try {
        return await this.place(
          owner,
          dto,
          portalReference(last + 1),
          idempotencyKey,
          requestHash,
        );
      } catch (error) {
        // Another booking took the same number at the same moment: take the next one.
        if (
          !(error instanceof ConflictException) ||
          attempt >= MAX_REFERENCE_RETRIES
        ) {
          throw error;
        }
      }
    }
  }

  private async place(
    owner: OrderOwner,
    dto: MerchantDeliveryFields,
    merchantOrderRef: string,
    idempotencyKey: string | null,
    requestHash: string,
  ): Promise<CreateOrderResult> {
    if (idempotencyKey) {
      await this.forgetExpiredIdempotencyKeys(owner.merchantUserId);
      const replay = await this.replay(owner, idempotencyKey, requestHash);
      if (replay) {
        return replay;
      }
    }

    await this.ensureReferenceIsFree(owner, merchantOrderRef);

    const fee = this.pricing.calculateFee(
      dto.dropoffAddress,
      dto.weightKg,
      dto.size,
    );

    for (let attempt = 1; ; attempt++) {
      const trackingNumber = generateParcelTrackingNumber();
      try {
        const body = await this.repository.createOrderWithParcel(
          {
            source: owner.source,
            merchantUserId: owner.merchantUserId,
            merchantOrderRef,
            trackingNumber,
            businessName: owner.senderName,
            recipientName: dto.recipientName,
            recipientPhone: dto.recipientPhone,
            pickupAddress: dto.pickupAddress,
            dropoffAddress: dto.dropoffAddress,
            weightKg: dto.weightKg,
            size: dto.size,
            notes: dto.notes,
            costLkr: fee.totalCostLkr,
          },
          idempotencyKey
            ? {
                key: idempotencyKey,
                requestHash,
                responseStatus: HttpStatus.CREATED,
              }
            : null,
          ({ orderId, createdAt }): CreatedMerchantApiOrder => ({
            orderId,
            merchantOrderRef,
            trackingNumber,
            status: 'CREATED',
            deliveryFeeLkr: fee.totalCostLkr,
            estimatedDeliveryDays: fee.estimatedDays,
            createdAt: createdAt.toISOString(),
          }),
        );

        this.logger.log(`Order ${trackingNumber} created through ${owner.via}`);
        return { statusCode: HttpStatus.CREATED, body, replayed: false };
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        // A concurrent request with the same Idempotency-Key won the race: answer like it.
        if (idempotencyKey) {
          const replay = await this.replay(owner, idempotencyKey, requestHash);
          if (replay) {
            return replay;
          }
        }
        // A concurrent request with the same merchantOrderRef won the race.
        await this.ensureReferenceIsFree(owner, merchantOrderRef);
        // Otherwise the random tracking number collided: try another one.
        if (attempt >= MAX_TRACKING_NUMBER_RETRIES) {
          throw error;
        }
      }
    }
  }

  /**
   * The current state of one of this merchant's orders, found by the
   * merchant's own reference or by SwiftDrop's orderId (a UUID). The reference
   * is tried first, so a reference that looks like a UUID still works.
   * Another merchant's order is a 404.
   */
  async getOrder(
    merchant: ApiKeyPrincipal,
    referenceOrId: string,
  ): Promise<MerchantApiOrderView> {
    const order =
      (await this.repository.findOrderByReference(
        merchant.merchantUserId,
        referenceOrId,
      )) ??
      (UUID_PATTERN.test(referenceOrId)
        ? await this.repository.findOrderById(
            merchant.merchantUserId,
            referenceOrId.toLowerCase(),
          )
        : null);
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return toView(order);
  }

  /** Housekeeping only: a failure here must never block the order. */
  private async forgetExpiredIdempotencyKeys(
    merchantUserId: string,
  ): Promise<void> {
    try {
      await this.repository.deleteIdempotencyKeysOlderThan(
        merchantUserId,
        new Date(Date.now() - IDEMPOTENCY_KEY_TTL_MS),
      );
    } catch {
      this.logger.warn('Could not remove expired idempotency keys');
    }
  }

  private async replay(
    merchant: Pick<ApiKeyPrincipal, 'merchantUserId'>,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<CreateOrderResult | null> {
    const stored = await this.repository.findIdempotentResponse(
      merchant.merchantUserId,
      idempotencyKey,
    );
    if (!stored) {
      return null;
    }
    if (stored.requestHash !== requestHash) {
      throw new UnprocessableEntityException(
        'This Idempotency-Key was already used with a different request body',
      );
    }
    return {
      statusCode: stored.responseStatus,
      body: stored.responseBody as CreatedMerchantApiOrder,
      replayed: true,
    };
  }

  private async ensureReferenceIsFree(
    merchant: Pick<ApiKeyPrincipal, 'merchantUserId'>,
    merchantOrderRef: string,
  ): Promise<void> {
    const existing = await this.repository.findOrderByReference(
      merchant.merchantUserId,
      merchantOrderRef,
    );
    if (existing) {
      throw new ConflictException({
        statusCode: HttpStatus.CONFLICT,
        error: 'Conflict',
        message: `An order with merchantOrderRef "${merchantOrderRef}" already exists`,
        trackingNumber: existing.trackingNumber,
      });
    }
  }
}

function parseIdempotencyKey(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const key = raw.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new BadRequestException(
      'Idempotency-Key must be 1–255 printable characters, e.g. a UUID',
    );
  }
  return key;
}

/** Stable fingerprint of the validated body: same fields → same hash, whatever the key order. */
export function hashRequest(
  dto: MerchantDeliveryFields & { merchantOrderRef: string },
): string {
  const canonical = JSON.stringify([
    dto.merchantOrderRef,
    dto.recipientName,
    dto.recipientPhone,
    dto.pickupAddress,
    dto.dropoffAddress,
    dto.weightKg,
    dto.size,
    dto.notes ?? null,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

/** WEB-1001 for the first portal order, then WEB-1002 and so on. */
export function portalReference(nextNumber: number): string {
  return `WEB-${Math.max(nextNumber, FIRST_PORTAL_REFERENCE)}`;
}

function toView(order: ApiOrderRecord): MerchantApiOrderView {
  return {
    orderId: order.id,
    merchantOrderRef: order.reference,
    trackingNumber: order.trackingNumber,
    status: order.parcel?.status ?? null,
    deliveryFeeLkr: order.parcel
      ? Number(order.parcel.costLkr.toString())
      : null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: (order.parcel?.updatedAt ?? order.updatedAt).toISOString(),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
