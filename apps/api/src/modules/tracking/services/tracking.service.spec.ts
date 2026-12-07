import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AuthenticatedUser } from '../../auth/decorators/current-user.decorator.js';
import type {
  ParcelReadRecord,
  PublicTrackingResponse,
} from '../domain/parcel.types.js';
import {
  CustomerParcelReader,
  PublicParcelReader,
} from '../ports/parcel-reader.port.js';
import { TrackingService } from './tracking.service.js';
import { PublicTrackingService } from './public-tracking.service.js';
import { BuyerTrackingLinkService } from './buyer-tracking-link.service.js';

describe('TrackingService (isolated reader)', () => {
  const user: AuthenticatedUser = {
    id: 'customer-a',
    email: 'customer@example.test',
    role: 'CUSTOMER',
  };
  // Test fixture only. BOOKED is deliberately not a production status mapping.
  const record = (): ParcelReadRecord => ({
    id: 'parcel-a',
    customerId: user.id,
    trackingNumber: 'TEST-123',
    status: 'BOOKED',
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-02T00:00:00Z',
    origin: 'Full private pickup address',
    destination: 'Full private recipient address',
    history: [
      {
        status: 'BOOKED',
        occurredAt: '2026-11-01T00:00:00Z',
        internalNote: 'Internal dispatch note',
      },
    ],
  });
  const publicNumber = 'SD-0123456789ABCDEFFEDCBA9876543210';
  const publicRecord = (): PublicTrackingResponse => ({
    ...record(),
    trackingNumber: publicNumber,
    orderRef: 'GL-45',
    recipientName: 'Buyer Name',
    destination: 'Buyer Delivery Address',
    packageSize: 'MEDIUM',
    weightKg: 0.65,
  });
  let service: TrackingService;
  let publicService: PublicTrackingService;
  let reader: jest.Mocked<CustomerParcelReader & PublicParcelReader>;
  let buyerTrackingLinks: {
    resolve: jest.Mock;
    createToken: jest.Mock;
  };

  beforeEach(async () => {
    reader = {
      findPublicParcel: jest.fn(),
      findSharedParcel: jest.fn(),
      findCustomerParcel: jest.fn(),
      listCustomerParcels: jest.fn(),
    };
    buyerTrackingLinks = {
      resolve: jest.fn(),
      createToken: jest.fn(),
    };
    const module = await Test.createTestingModule({
      providers: [
        TrackingService,
        PublicTrackingService,
        { provide: CustomerParcelReader, useValue: reader },
        { provide: PublicParcelReader, useValue: reader },
        { provide: BuyerTrackingLinkService, useValue: buyerTrackingLinks },
      ],
    }).compile();
    service = module.get(TrackingService);
    publicService = module.get(PublicTrackingService);
  });

  it('returns only the public allowlist, including nested history fields', async () => {
    const source = Object.assign(publicRecord(), {
      customerName: 'Private Name',
      phoneNumber: 'Private Phone',
      paymentData: { account: 'Private Payment' },
      internalNotes: 'Private Notes',
    });
    reader.findPublicParcel.mockResolvedValue(source);
    const result = await publicService.getPublicTracking(
      `  ${publicNumber.toLowerCase()} `,
    );
    expect(reader.findPublicParcel.mock.calls).toEqual([[publicNumber]]);
    expect(result).toEqual({
      trackingNumber: publicNumber,
      status: 'BOOKED',
      updatedAt: '2026-11-02T00:00:00Z',
      orderRef: 'GL-45',
      recipientName: 'Buyer Name',
      destination: 'Buyer Delivery Address',
      packageSize: 'MEDIUM',
      weightKg: 0.65,
      history: [{ status: 'BOOKED', occurredAt: '2026-11-01T00:00:00Z' }],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /Private|private|Internal|customer-a|parcel-a/,
    );
    expect(result.history).not.toBe(source.history);
    expect(result.history[0]).not.toBe(source.history[0]);
  });

  it('does not invent events or optional timestamps', async () => {
    reader.findPublicParcel.mockResolvedValue({
      ...publicRecord(),
      history: [],
      updatedAt: undefined,
    });
    const result = await publicService.getPublicTracking(publicNumber);
    expect(result.history).toEqual([]);
    expect(result).not.toHaveProperty('updatedAt');
  });

  it.each([null, { ...record(), trackingNumber: 'OTHER-123' }])(
    'returns 404 for missing or mismatched public records',
    async (parcel) => {
      reader.findPublicParcel.mockResolvedValue(parcel);
      await expect(
        publicService.getPublicTracking(publicNumber),
      ).rejects.toBeInstanceOf(NotFoundException);
    },
  );

  it('does not query legacy identifiers even if a matching private parcel exists', async () => {
    reader.findPublicParcel.mockResolvedValue(record());
    await expect(
      publicService.getPublicTracking('SD-21011'),
    ).rejects.toMatchObject({
      response: { statusCode: 404, message: 'Parcel not found' },
    });
    expect(reader.findPublicParcel.mock.calls).toHaveLength(0);
  });

  it('resolves a signed buyer link to one parcel and returns only public fields', async () => {
    const parcelId = 'c4b38f60-d2f6-4f34-919f-92b5a5c42e4c';
    buyerTrackingLinks.resolve.mockReturnValue({
      parcelId,
      orderRef: 'GL-45',
    });
    reader.findSharedParcel.mockResolvedValue(publicRecord());

    await expect(
      publicService.getSharedTracking('signed-token'),
    ).resolves.toEqual({
      status: 'BOOKED',
      updatedAt: '2026-11-02T00:00:00Z',
      orderRef: 'GL-45',
      recipientName: 'Buyer Name',
      destination: 'Buyer Delivery Address',
      packageSize: 'MEDIUM',
      weightKg: 0.65,
      history: [{ status: 'BOOKED', occurredAt: '2026-11-01T00:00:00Z' }],
    });
    expect(reader.findSharedParcel.mock.calls).toEqual([[parcelId]]);
  });

  it('uses the signed order reference when the parcel relation is unavailable', async () => {
    buyerTrackingLinks.resolve.mockReturnValue({
      parcelId: 'c4b38f60-d2f6-4f34-919f-92b5a5c42e4c',
      orderRef: 'GL-SIGNED',
    });
    reader.findSharedParcel.mockResolvedValue({
      ...publicRecord(),
      orderRef: undefined,
    });

    await expect(
      publicService.getSharedTracking('signed-token'),
    ).resolves.toMatchObject({ orderRef: 'GL-SIGNED' });
  });

  it('does not query persistence for an invalid buyer link', async () => {
    buyerTrackingLinks.resolve.mockReturnValue(null);
    await expect(
      publicService.getSharedTracking('invalid-token'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(reader.findSharedParcel.mock.calls).toHaveLength(0);
  });

  it('returns customer details only after matching the authenticated owner', async () => {
    reader.findCustomerParcel.mockResolvedValue(record());
    const result = await service.getCustomerTracking(user, ' test-123 ');
    expect(reader.findCustomerParcel.mock.calls).toEqual([
      [user.id, 'TEST-123'],
    ]);
    expect(result).toMatchObject({
      id: 'parcel-a',
      origin: record().origin,
      destination: record().destination,
    });
    expect(JSON.stringify(result)).not.toContain('Internal dispatch note');
    expect(result).not.toHaveProperty('customerId');
    expect(reader.findPublicParcel.mock.calls).toHaveLength(0);
  });

  it.each([
    null,
    { ...record(), customerId: 'customer-b' },
    { ...record(), customerId: null },
    { ...record(), trackingNumber: 'OTHER-123' },
  ])(
    'uses the same 404 for missing, other-owned, or mismatched private records',
    async (parcel) => {
      reader.findCustomerParcel.mockResolvedValue(parcel);
      await expect(
        service.getCustomerTracking(user, 'TEST-123'),
      ).rejects.toMatchObject({
        response: { statusCode: 404, message: 'Parcel not found' },
      });
    },
  );

  it.each([null, undefined, { ...user, id: '' }, { ...user, id: '  ' }])(
    'rejects missing identities before reading storage',
    async (identity) => {
      await expect(
        service.getCustomerTracking(identity, 'TEST-123'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(reader.findCustomerParcel.mock.calls).toHaveLength(0);
    },
  );

  it.each(['MERCHANT', 'COURIER', 'ADMIN', 'DISPATCHER'] as const)(
    'rejects the %s role before reading storage',
    async (role) => {
      await expect(
        service.getCustomerTracking({ ...user, role }, 'TEST-123'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(reader.findCustomerParcel.mock.calls).toHaveLength(0);
    },
  );

  it('validates service calls even when no HTTP validation pipe is involved', async () => {
    await expect(
      publicService.getPublicTracking('../bad'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.getCustomerTracking(user, '')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(reader.findPublicParcel.mock.calls).toHaveLength(0);
    expect(reader.findCustomerParcel.mock.calls).toHaveLength(0);
  });

  it('propagates reader failures instead of returning fake or empty data', async () => {
    const failure = new Error('Reader unavailable');
    reader.findPublicParcel.mockRejectedValue(failure);
    reader.findCustomerParcel.mockRejectedValue(failure);
    await expect(publicService.getPublicTracking(publicNumber)).rejects.toBe(
      failure,
    );
    await expect(service.getCustomerTracking(user, 'TEST-123')).rejects.toBe(
      failure,
    );
  });
});
