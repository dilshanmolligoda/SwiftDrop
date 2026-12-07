import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PackageSize, ParcelStatus } from '../../../generated/prisma/enums.js';
import type { PricingService } from '../../pricing/pricing.service.js';
import type { CreateMerchantApiOrderDto } from '../dto/create-merchant-api-order.dto.js';
import type {
  ApiOrderRecord,
  MerchantApiOrdersRepository,
  NewApiOrder,
} from '../repositories/merchant-api-orders.repository.js';
import type { ApiKeyPrincipal } from './api-keys.service.js';
import {
  portalReference,
  hashRequest,
  IDEMPOTENCY_KEY_TTL_MS,
  MerchantApiOrdersService,
} from './merchant-api-orders.service.js';

const MERCHANT: ApiKeyPrincipal = {
  apiKeyId: 'key-1',
  keyPrefix: 'sd_abcdefgh',
  merchantUserId: 'merchant-user-1',
  businessName: 'Lanka Gadgets',
};

const ORDER: CreateMerchantApiOrderDto = {
  merchantOrderRef: 'LG-1001',
  recipientName: 'Nimal Perera',
  recipientPhone: '+94 77 123 4567',
  pickupAddress: '12 Galle Road, Colombo 03',
  dropoffAddress: '45 Kandy Road, Kandy',
  weightKg: 1.5,
  size: PackageSize.SMALL,
};

const FEE = {
  baseFee: 450,
  weightSurcharge: 0,
  sizeMultiplier: 1,
  totalCostLkr: 450,
  estimatedDays: 3,
  zoneCategory: 'ISLAND_WIDE' as const,
};

const CREATED_AT = new Date('2026-12-07T08:00:00.000Z');

function existingOrder(): ApiOrderRecord {
  return {
    id: 'order-1',
    reference: 'LG-1001',
    trackingNumber: 'SD-EXISTING',
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    parcel: {
      status: ParcelStatus.IN_TRANSIT,
      costLkr: { toString: () => '450.00' },
      updatedAt: new Date('2026-12-07T10:00:00.000Z'),
    },
  };
}

describe('MerchantApiOrdersService', () => {
  let repository: {
    findIdempotentResponse: jest.Mock;
    findOrderByReference: jest.Mock;
    findOrderById: jest.Mock;
    findSenderName: jest.Mock;
    deleteIdempotencyKeysOlderThan: jest.Mock;
    findLastPortalReferenceNumber: jest.Mock;
    createOrderWithParcel: jest.Mock;
  };
  let calculateFee: jest.Mock;
  let service: MerchantApiOrdersService;

  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    repository = {
      findIdempotentResponse: jest.fn().mockResolvedValue(null),
      findOrderByReference: jest.fn().mockResolvedValue(null),
      findOrderById: jest.fn().mockResolvedValue(null),
      findSenderName: jest.fn().mockResolvedValue('Lanka Gadgets'),
      deleteIdempotencyKeysOlderThan: jest.fn().mockResolvedValue(0),
      findLastPortalReferenceNumber: jest.fn().mockResolvedValue(0),
      createOrderWithParcel: jest.fn(
        (
          _order: NewApiOrder,
          _idempotency: unknown,
          build: (c: { orderId: string; createdAt: Date }) => object,
        ) =>
          Promise.resolve(build({ orderId: 'order-1', createdAt: CREATED_AT })),
      ),
    };
    calculateFee = jest.fn().mockReturnValue(FEE);
    service = new MerchantApiOrdersService(
      repository as unknown as MerchantApiOrdersRepository,
      { calculateFee } as unknown as PricingService,
    );
  });

  describe('createOrder', () => {
    it('prices the delivery and creates the order with its parcel', async () => {
      const result = await service.createOrder(MERCHANT, ORDER, undefined);

      expect(calculateFee).toHaveBeenCalledWith(
        ORDER.dropoffAddress,
        ORDER.weightKg,
        ORDER.size,
      );
      const [saved, idempotency] = repository.createOrderWithParcel.mock
        .calls[0] as [NewApiOrder, unknown];
      expect(saved).toMatchObject({
        source: 'API',
        merchantUserId: MERCHANT.merchantUserId,
        merchantOrderRef: 'LG-1001',
        businessName: 'Lanka Gadgets',
        recipientPhone: ORDER.recipientPhone,
        pickupAddress: ORDER.pickupAddress,
        dropoffAddress: ORDER.dropoffAddress,
        costLkr: 450,
      });
      expect(saved.trackingNumber).toMatch(/^SD-[0-9A-F]{32}$/);
      expect(idempotency).toBeNull();

      expect(result).toEqual({
        statusCode: 201,
        replayed: false,
        body: {
          orderId: 'order-1',
          merchantOrderRef: 'LG-1001',
          trackingNumber: saved.trackingNumber,
          status: 'CREATED',
          deliveryFeeLkr: 450,
          estimatedDeliveryDays: 3,
          createdAt: CREATED_AT.toISOString(),
        },
      });
    });

    it('stores the response under the Idempotency-Key with the request fingerprint', async () => {
      await service.createOrder(MERCHANT, ORDER, ' order-LG-1001 ');

      const [, idempotency] = repository.createOrderWithParcel.mock
        .calls[0] as [NewApiOrder, unknown];
      expect(idempotency).toEqual({
        key: 'order-LG-1001',
        requestHash: hashRequest(ORDER),
        responseStatus: 201,
      });
    });

    it('returns the stored response for a retry with the same key and body', async () => {
      const stored = { orderId: 'order-1', trackingNumber: 'SD-FIRST' };
      repository.findIdempotentResponse.mockResolvedValue({
        requestHash: hashRequest(ORDER),
        responseStatus: 201,
        responseBody: stored,
      });

      const result = await service.createOrder(MERCHANT, ORDER, 'retry-key');

      expect(result).toEqual({ statusCode: 201, body: stored, replayed: true });
      expect(repository.createOrderWithParcel).not.toHaveBeenCalled();
      expect(repository.findIdempotentResponse).toHaveBeenCalledWith(
        MERCHANT.merchantUserId,
        'retry-key',
      );
    });

    it('returns 422 when an Idempotency-Key is reused with a different body', async () => {
      repository.findIdempotentResponse.mockResolvedValue({
        requestHash: hashRequest({ ...ORDER, weightKg: 9 }),
        responseStatus: 201,
        responseBody: {},
      });

      await expect(
        service.createOrder(MERCHANT, ORDER, 'reused-key'),
      ).rejects.toThrow(UnprocessableEntityException);
      expect(repository.createOrderWithParcel).not.toHaveBeenCalled();
    });

    it.each(['', '   ', 'has space', 'é', 'x'.repeat(256)])(
      'returns 400 for an invalid Idempotency-Key (%p)',
      async (key) => {
        await expect(service.createOrder(MERCHANT, ORDER, key)).rejects.toThrow(
          BadRequestException,
        );
      },
    );

    it('returns 409 with the tracking number when the order reference was already used', async () => {
      repository.findOrderByReference.mockResolvedValue(existingOrder());

      const error = await service
        .createOrder(MERCHANT, ORDER, undefined)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        trackingNumber: 'SD-EXISTING',
      });
      expect(repository.createOrderWithParcel).not.toHaveBeenCalled();
    });

    it('answers like the winner when a concurrent request with the same key commits first', async () => {
      const stored = { orderId: 'order-1', trackingNumber: 'SD-WINNER' };
      repository.createOrderWithParcel.mockRejectedValueOnce({
        code: 'P2002',
      });
      repository.findIdempotentResponse
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          requestHash: hashRequest(ORDER),
          responseStatus: 201,
          responseBody: stored,
        });

      const result = await service.createOrder(MERCHANT, ORDER, 'race-key');

      expect(result).toEqual({ statusCode: 201, body: stored, replayed: true });
    });

    it('returns 409 when a concurrent request with the same reference commits first', async () => {
      repository.createOrderWithParcel.mockRejectedValueOnce({
        code: 'P2002',
      });
      repository.findOrderByReference
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(existingOrder());

      await expect(
        service.createOrder(MERCHANT, ORDER, undefined),
      ).rejects.toThrow(ConflictException);
    });

    it('retries with a new tracking number when it collides', async () => {
      repository.createOrderWithParcel.mockRejectedValueOnce({
        code: 'P2002',
      });

      const result = await service.createOrder(MERCHANT, ORDER, undefined);

      expect(repository.createOrderWithParcel).toHaveBeenCalledTimes(2);
      expect(result.statusCode).toBe(201);
    });

    it('does not swallow other database errors', async () => {
      repository.createOrderWithParcel.mockRejectedValue(new Error('db down'));

      await expect(
        service.createOrder(MERCHANT, ORDER, undefined),
      ).rejects.toThrow('db down');
    });
  });

  describe('Idempotency-Key expiry', () => {
    it('forgets keys older than 24 hours before checking for a replay', async () => {
      const before = Date.now();
      await service.createOrder(MERCHANT, ORDER, 'key-1');

      const [merchantUserId, cutoff] = repository.deleteIdempotencyKeysOlderThan
        .mock.calls[0] as [string, Date];
      expect(merchantUserId).toBe(MERCHANT.merchantUserId);
      expect(cutoff.getTime()).toBeGreaterThanOrEqual(
        before - IDEMPOTENCY_KEY_TTL_MS,
      );
      expect(cutoff.getTime()).toBeLessThanOrEqual(
        Date.now() - IDEMPOTENCY_KEY_TTL_MS,
      );
      expect(
        repository.deleteIdempotencyKeysOlderThan.mock.invocationCallOrder[0],
      ).toBeLessThan(
        repository.findIdempotentResponse.mock.invocationCallOrder[0],
      );
    });

    it('does nothing when the request has no Idempotency-Key', async () => {
      await service.createOrder(MERCHANT, ORDER, undefined);

      expect(repository.deleteIdempotencyKeysOlderThan).not.toHaveBeenCalled();
    });

    it('still books the order when the clean-up fails', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      repository.deleteIdempotencyKeysOlderThan.mockRejectedValue(
        new Error('database busy'),
      );

      const result = await service.createOrder(MERCHANT, ORDER, 'key-2');

      expect(result.statusCode).toBe(201);
    });
  });

  describe('createPortalDelivery', () => {
    const FIELDS = { ...ORDER, merchantOrderRef: undefined };
    const REQUEST_ID = '3f0c1a52-6a3e-4c55-9d1e-2b7a4f8c9e10';

    it('books like the API, with source PORTAL and the sender name from the account', async () => {
      const result = await service.createPortalDelivery('merchant-user-1', {
        ...FIELDS,
        merchantOrderRef: 'SHOP-77',
      });

      expect(repository.findSenderName).toHaveBeenCalledWith('merchant-user-1');
      const [saved] = repository.createOrderWithParcel.mock.calls[0] as [
        NewApiOrder,
      ];
      expect(saved).toMatchObject({
        source: 'PORTAL',
        merchantOrderRef: 'SHOP-77',
        businessName: 'Lanka Gadgets',
        costLkr: 450,
      });
      expect(result.statusCode).toBe(201);
      expect(result.body.merchantOrderRef).toBe('SHOP-77');
    });

    it('uses the next WEB- number when the merchant leaves the reference empty', async () => {
      repository.findLastPortalReferenceNumber.mockResolvedValue(1004);

      const result = await service.createPortalDelivery('merchant-user-1', {
        ...FIELDS,
        merchantOrderRef: '',
      });

      expect(result.body.merchantOrderRef).toBe('WEB-1005');
    });

    it('takes the next number when another booking used it at the same moment', async () => {
      repository.findLastPortalReferenceNumber
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(1001);
      repository.findOrderByReference
        .mockResolvedValueOnce(existingOrder())
        .mockResolvedValue(null);

      const result = await service.createPortalDelivery('merchant-user-1', {
        ...FIELDS,
      });

      expect(result.body.merchantOrderRef).toBe('WEB-1002');
    });

    it('uses requestId as the idempotency key, so a retry returns the first booking', async () => {
      await service.createPortalDelivery('merchant-user-1', {
        ...FIELDS,
        requestId: REQUEST_ID,
      });
      const [, idempotency] = repository.createOrderWithParcel.mock
        .calls[0] as [NewApiOrder, { key: string; requestHash: string }];
      expect(idempotency.key).toBe(REQUEST_ID);

      const stored = { orderId: 'order-1', merchantOrderRef: 'WEB-X' };
      repository.findIdempotentResponse.mockResolvedValue({
        requestHash: idempotency.requestHash,
        responseStatus: 201,
        responseBody: stored,
      });
      const retry = await service.createPortalDelivery('merchant-user-1', {
        ...FIELDS,
        requestId: REQUEST_ID,
      });

      expect(retry).toEqual({ statusCode: 201, body: stored, replayed: true });
      expect(repository.createOrderWithParcel).toHaveBeenCalledTimes(1);
    });

    it('returns 409 when the given reference is already used', async () => {
      repository.findOrderByReference.mockResolvedValue(existingOrder());

      await expect(
        service.createPortalDelivery('merchant-user-1', {
          ...FIELDS,
          merchantOrderRef: 'LG-1001',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('portalReference', () => {
    it('starts at WEB-1001 and counts up', () => {
      expect(portalReference(1)).toBe('WEB-1001');
      expect(portalReference(1002)).toBe('WEB-1002');
    });
  });

  describe('getOrder', () => {
    it("returns the order with the parcel's live status", async () => {
      repository.findOrderByReference.mockResolvedValue(existingOrder());

      await expect(service.getOrder(MERCHANT, 'LG-1001')).resolves.toEqual({
        orderId: 'order-1',
        merchantOrderRef: 'LG-1001',
        trackingNumber: 'SD-EXISTING',
        status: ParcelStatus.IN_TRANSIT,
        deliveryFeeLkr: 450,
        createdAt: CREATED_AT.toISOString(),
        updatedAt: '2026-12-07T10:00:00.000Z',
      });
      expect(repository.findOrderByReference).toHaveBeenCalledWith(
        MERCHANT.merchantUserId,
        'LG-1001',
      );
    });

    it('falls back to the orderId when the value is a UUID and no reference matches', async () => {
      const orderId = 'A1B2C3D4-0000-4000-8000-000000000001';
      repository.findOrderById.mockResolvedValue(existingOrder());

      const view = await service.getOrder(MERCHANT, orderId);

      expect(view.trackingNumber).toBe('SD-EXISTING');
      expect(repository.findOrderById).toHaveBeenCalledWith(
        MERCHANT.merchantUserId,
        orderId.toLowerCase(),
      );
    });

    it('does not look up by id when the value is not a UUID', async () => {
      await expect(service.getOrder(MERCHANT, 'NOPE')).rejects.toThrow(
        NotFoundException,
      );
      expect(repository.findOrderById).not.toHaveBeenCalled();
    });

    it("returns 404 for an unknown or another merchant's order", async () => {
      await expect(
        service.getOrder(MERCHANT, 'a1b2c3d4-0000-4000-8000-000000000001'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('hashRequest', () => {
    it('ignores property order and changes when any field changes', () => {
      const reordered = Object.fromEntries(
        Object.entries(ORDER).reverse(),
      ) as unknown as CreateMerchantApiOrderDto;

      expect(hashRequest(reordered)).toBe(hashRequest(ORDER));
      expect(hashRequest({ ...ORDER, notes: 'Ring twice' })).not.toBe(
        hashRequest(ORDER),
      );
    });
  });
});
