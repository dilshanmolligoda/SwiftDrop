import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

const TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;
const MAX_TOKEN_LENGTH = 2048;
const PARCEL_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface BuyerTrackingClaims {
  readonly version: 1;
  readonly purpose: 'buyer-tracking';
  readonly parcelId: string;
  readonly orderRef: string;
  readonly expiresAt: number;
}

@Injectable()
export class BuyerTrackingLinkService {
  private readonly secret: string;

  constructor(config: ConfigService) {
    this.secret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  createToken(parcelId: string, orderRef: string): string {
    if (
      !PARCEL_ID_PATTERN.test(parcelId) ||
      orderRef.length === 0 ||
      orderRef.length > 128
    ) {
      throw new Error('Unable to create buyer tracking link');
    }
    const claims: BuyerTrackingClaims = {
      version: 1,
      purpose: 'buyer-tracking',
      parcelId,
      orderRef,
      expiresAt: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    };
    const encoded = Buffer.from(JSON.stringify(claims), 'utf8').toString(
      'base64url',
    );
    const signature = createHmac('sha256', this.secret)
      .update(`swiftdrop:buyer-tracking:v1.${encoded}`)
      .digest('base64url');
    return `${encoded}.${signature}`;
  }

  resolve(token: unknown): {
    parcelId: string;
    orderRef: string;
  } | null {
    if (
      typeof token !== 'string' ||
      token.length > MAX_TOKEN_LENGTH ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)
    ) {
      return null;
    }

    const [encoded, suppliedSignature] = token.split('.');
    if (!encoded || !suppliedSignature) return null;

    const expectedSignature = createHmac('sha256', this.secret)
      .update(`swiftdrop:buyer-tracking:v1.${encoded}`)
      .digest();
    const actualSignature = Buffer.from(suppliedSignature, 'base64url');
    if (
      actualSignature.length !== expectedSignature.length ||
      !timingSafeEqual(actualSignature, expectedSignature) ||
      actualSignature.toString('base64url') !== suppliedSignature ||
      Buffer.from(encoded, 'base64url').toString('base64url') !== encoded
    ) {
      return null;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8'),
      ) as unknown;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return null;
    }
    const claims = payload as Partial<BuyerTrackingClaims>;
    if (
      claims.version !== 1 ||
      claims.purpose !== 'buyer-tracking' ||
      typeof claims.parcelId !== 'string' ||
      !PARCEL_ID_PATTERN.test(claims.parcelId) ||
      typeof claims.orderRef !== 'string' ||
      claims.orderRef.length === 0 ||
      claims.orderRef.length > 128 ||
      typeof claims.expiresAt !== 'number' ||
      !Number.isSafeInteger(claims.expiresAt) ||
      claims.expiresAt <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return { parcelId: claims.parcelId, orderRef: claims.orderRef };
  }
}
