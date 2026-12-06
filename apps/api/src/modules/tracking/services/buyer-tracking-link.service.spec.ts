import type { ConfigService } from '@nestjs/config';
import { BuyerTrackingLinkService } from './buyer-tracking-link.service.js';

describe('BuyerTrackingLinkService', () => {
  const parcelId = 'c4b38f60-d2f6-4f34-919f-92b5a5c42e4c';
  const orderRef = 'GL-45';
  let service: BuyerTrackingLinkService;

  beforeEach(() => {
    service = new BuyerTrackingLinkService({
      getOrThrow: () => 'buyer-link-test-secret',
    } as unknown as ConfigService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('creates a signed token scoped to one parcel and order reference', () => {
    const token = service.createToken(parcelId, orderRef);
    expect(service.resolve(token)).toEqual({ parcelId, orderRef });
  });

  it('rejects malformed and modified tokens', () => {
    const token = service.createToken(parcelId, orderRef);
    const [payload, signature] = token.split('.');
    expect(service.resolve('not-a-token')).toBeNull();
    expect(service.resolve(`${payload}.${'A'.repeat(43)}`)).toBeNull();
    expect(service.resolve(`${payload}.${signature}extra`)).toBeNull();
  });

  it('expires tokens after one year', () => {
    const now = Date.now();
    const token = service.createToken(parcelId, orderRef);
    jest.spyOn(Date, 'now').mockReturnValue(now + 366 * 24 * 60 * 60 * 1000);
    expect(service.resolve(token)).toBeNull();
  });
});
