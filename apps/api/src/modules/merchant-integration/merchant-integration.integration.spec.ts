/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- supertest bodies and jest matchers are typed `any` */
import { randomUUID } from 'node:crypto';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { ApprovalStatus, Role } from '../../generated/prisma/enums.js';
import { OutboxWriter } from '../../infrastructure/outbox/outbox.writer.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { ApprovalGuard } from '../auth/guards/approval.guard.js';
import { CsrfGuard } from '../auth/guards/csrf.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { MerchantSettingsService } from '../merchant-settings/merchant-settings.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { UsersService } from '../users/users.service.js';
import { MerchantApiKeysController } from './controllers/merchant-api-keys.controller.js';
import { MerchantApiController } from './controllers/merchant-api.controller.js';
import { MerchantDeliveriesController } from './controllers/merchant-deliveries.controller.js';
import { ApiKeyGuard } from './guards/api-key.guard.js';
import { ApiKeyRateLimiter } from './services/api-key-rate-limiter.js';
import { ApiKeysRepository } from './repositories/api-keys.repository.js';
import { MerchantApiOrdersRepository } from './repositories/merchant-api-orders.repository.js';
import { ApiKeysService } from './services/api-keys.service.js';
import { MerchantApiOrdersService } from './services/merchant-api-orders.service.js';

const SECRET = 'merchant-integration-integration-secret-32b!';
const ORIGIN = 'http://localhost:5173';
const MERCHANT = '66666666-6666-4666-8666-666666666666';
const OTHER_MERCHANT = '77777777-7777-4777-8777-777777777777';
const PENDING_MERCHANT = '88888888-8888-4888-8888-888888888888';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

/** Just enough of Prisma for this module, kept in memory. */
function createFakePrisma() {
  const users = new Map<string, Row>();
  const apiKeys = new Map<string, Row>();
  const orders = new Map<string, Row>();
  const parcels = new Map<string, Row>();
  const outbox: Row[] = [];
  const idempotency = new Map<string, Row>();

  const uniqueViolation = () =>
    Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

  const merchantOf = (merchantUserId: string) => {
    const user = users.get(merchantUserId)!;
    return {
      id: user.id,
      fullName: `${String(user.id)} account`,
      role: user.role,
      isActive: user.isActive,
      approvalStatus: user.approvalStatus,
      merchantProfile: { businessName: user.businessName },
    };
  };

  const merchantOrder = {
    create: jest.fn(({ data }: { data: Row }) => {
      const taken = [...orders.values()].some(
        (o) =>
          o.merchantUserId === data.merchantUserId &&
          o.reference === data.reference,
      );
      if (taken) return Promise.reject(uniqueViolation());
      const now = new Date();
      const row = { id: randomUUID(), createdAt: now, updatedAt: now, ...data };
      orders.set(row.id, row);
      return Promise.resolve(row);
    }),
    findMany: jest.fn(
      ({
        where,
      }: {
        where: { merchantUserId: string; reference: { startsWith: string } };
      }) =>
        Promise.resolve(
          [...orders.values()].filter(
            (o) =>
              o.merchantUserId === where.merchantUserId &&
              (o.reference as string).startsWith(where.reference.startsWith),
          ),
        ),
    ),
    findUnique: jest.fn(
      ({
        where,
      }: {
        where: {
          id?: string;
          merchantUserId_reference?: {
            merchantUserId: string;
            reference: string;
          };
        };
      }) => {
        const key = where.merchantUserId_reference;
        const order = where.id
          ? orders.get(where.id)
          : [...orders.values()].find(
              (o) =>
                o.merchantUserId === key?.merchantUserId &&
                o.reference === key?.reference,
            );
        if (!order) return Promise.resolve(null);
        const parcel = [...parcels.values()].find(
          (p) => p.merchantOrderId === order.id,
        );
        return Promise.resolve({ ...order, parcel: parcel ?? null });
      },
    ),
  };

  const tx = {
    merchantOrder,
    parcel: {
      create: jest.fn(({ data }: { data: Row }) => {
        const now = new Date();
        const row = {
          id: randomUUID(),
          ...data,
          costLkr: { toString: () => String(data.costLkr) },
          createdAt: now,
          updatedAt: now,
        };
        parcels.set(row.id, row);
        return Promise.resolve(row);
      }),
    },
    outboxEvent: {
      create: jest.fn(({ data }: { data: Row }) => {
        outbox.push(data);
        return Promise.resolve(data);
      }),
    },
    merchantApiIdempotencyKey: {
      deleteMany: jest.fn(
        ({
          where,
        }: {
          where: { merchantUserId: string; createdAt: { lt: Date } };
        }) => {
          let count = 0;
          for (const [id, row] of idempotency) {
            const created = (row.createdAt as Date | undefined) ?? new Date();
            if (
              row.merchantUserId === where.merchantUserId &&
              created < where.createdAt.lt
            ) {
              idempotency.delete(id);
              count += 1;
            }
          }
          return Promise.resolve({ count });
        },
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        const id = `${data.merchantUserId as string}:${data.key as string}`;
        if (idempotency.has(id)) return Promise.reject(uniqueViolation());
        const row = { createdAt: new Date(), ...data };
        idempotency.set(id, row);
        return Promise.resolve(row);
      }),
      findUnique: jest.fn(
        ({
          where,
        }: {
          where: {
            merchantUserId_key: { merchantUserId: string; key: string };
          };
        }) => {
          const { merchantUserId, key } = where.merchantUserId_key;
          return Promise.resolve(
            idempotency.get(`${merchantUserId}:${key}`) ?? null,
          );
        },
      ),
    },
  };

  const prisma = {
    ...tx,
    user: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) => {
        const merchant = users.has(where.id) ? merchantOf(where.id) : null;
        return Promise.resolve(merchant);
      }),
    },
    apiKey: {
      count: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          [...apiKeys.values()].filter(
            (k) => k.merchantUserId === where.merchantUserId && !k.revokedAt,
          ).length,
        ),
      ),
      create: jest.fn(({ data }: { data: Row }) => {
        const row = {
          id: randomUUID(),
          lastUsedAt: null,
          revokedAt: null,
          createdAt: new Date(),
          ...data,
        };
        apiKeys.set(row.id, row);
        return Promise.resolve(row);
      }),
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(
          [...apiKeys.values()].filter(
            (k) => k.merchantUserId === where.merchantUserId,
          ),
        ),
      ),
      findFirst: jest.fn(({ where }: { where: Row }) => {
        const key = apiKeys.get(where.id as string);
        return Promise.resolve(
          key && key.merchantUserId === where.merchantUserId ? key : null,
        );
      }),
      findUnique: jest.fn(({ where }: { where: { keyPrefix: string } }) => {
        const key = [...apiKeys.values()].find(
          (k) => k.keyPrefix === where.keyPrefix,
        );
        return Promise.resolve(
          key
            ? { ...key, merchant: merchantOf(key.merchantUserId as string) }
            : null,
        );
      }),
      update: jest.fn(
        ({ where, data }: { where: { id: string }; data: Row }) => {
          const row = { ...apiKeys.get(where.id), ...data };
          apiKeys.set(where.id, row);
          return Promise.resolve(row);
        },
      ),
    },
    $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };

  return { prisma, users, apiKeys, orders, parcels, outbox, idempotency };
}

/** Small limit so the 429 test is quick; every test uses fresh keys. */
const RATE_LIMIT = 10;

describe('Merchant integration API (integration)', () => {
  let app: INestApplication<App>;
  let jwt: JwtService;
  let db: ReturnType<typeof createFakePrisma>;
  const notifyApiKeyUpdated = jest.fn();

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    db = createFakePrisma();

    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              NODE_ENV: 'test',
              JWT_ACCESS_SECRET: SECRET,
              CORS_ORIGINS: ORIGIN,
              API_KEY_PEPPER: 'integration-test-pepper',
            }),
          ],
        }),
        JwtModule.register({ secret: SECRET }),
      ],
      controllers: [
        MerchantApiKeysController,
        MerchantApiController,
        MerchantDeliveriesController,
      ],
      providers: [
        ApiKeysRepository,
        ApiKeysService,
        ApiKeyGuard,
        {
          provide: ApiKeyRateLimiter,
          useFactory: () => new ApiKeyRateLimiter(RATE_LIMIT, 60_000),
        },
        MerchantApiOrdersRepository,
        MerchantApiOrdersService,
        OutboxWriter,
        PricingService,
        { provide: PrismaService, useValue: db.prisma },
        {
          provide: MerchantSettingsService,
          useValue: { notifyApiKeyUpdated },
        },
        {
          provide: UsersService,
          useValue: {
            findById: (id: string) => Promise.resolve(db.users.get(id) ?? null),
          },
        },
        { provide: APP_GUARD, useClass: CsrfGuard },
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: ApprovalGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();

    jwt = module.get(JwtService);
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    for (const map of [
      db.users,
      db.apiKeys,
      db.orders,
      db.parcels,
      db.idempotency,
    ]) {
      map.clear();
    }
    db.outbox.length = 0;
    notifyApiKeyUpdated.mockReset().mockResolvedValue(undefined);

    const user = (
      id: string,
      role: Role,
      approvalStatus: ApprovalStatus,
      businessName = '',
    ) =>
      db.users.set(id, {
        id,
        role,
        approvalStatus,
        isActive: true,
        businessName,
      });
    user(MERCHANT, Role.MERCHANT, ApprovalStatus.APPROVED, 'Lanka Gadgets');
    user(OTHER_MERCHANT, Role.MERCHANT, ApprovalStatus.APPROVED, 'Other Shop');
    user(PENDING_MERCHANT, Role.MERCHANT, ApprovalStatus.PENDING, 'New Shop');
    user(CUSTOMER, Role.CUSTOMER, ApprovalStatus.APPROVED);
  });

  const http = () => request(app.getHttpServer());
  const bearer = async (id: string) => {
    const role = db.users.get(id)!.role as Role;
    return `Bearer ${await jwt.signAsync({ sub: id, email: `${id}@example.test`, role })}`;
  };

  /** Creates a key through the portal, as the merchant would. */
  const issueKey = async (merchantId = MERCHANT): Promise<string> => {
    const res = await http()
      .post('/api/v1/merchant/api-keys')
      .set('Authorization', await bearer(merchantId))
      .set('Origin', ORIGIN)
      .send({ name: 'Online store' })
      .expect(201);
    return res.body.apiKey as string;
  };

  const order = (overrides: Record<string, unknown> = {}) => ({
    merchantOrderRef: 'LG-1001',
    recipientName: 'Nimal Perera',
    recipientPhone: '+94 77 123 4567',
    pickupAddress: '12 Galle Road, Colombo 03',
    dropoffAddress: '45 Peradeniya Road, Kandy',
    weightKg: 1.5,
    size: 'SMALL',
    ...overrides,
  });

  describe('API key management (portal)', () => {
    it('requires a signed-in user', async () => {
      await http().get('/api/v1/merchant/api-keys').expect(401);
    });

    it('is only for merchants', async () => {
      await http()
        .get('/api/v1/merchant/api-keys')
        .set('Authorization', await bearer(CUSTOMER))
        .expect(403);
    });

    it('is not available before the merchant is approved', async () => {
      await http()
        .post('/api/v1/merchant/api-keys')
        .set('Authorization', await bearer(PENDING_MERCHANT))
        .set('Origin', ORIGIN)
        .send({ name: 'Online store' })
        .expect(403);
    });

    it('shows a new key once, never caches it, and lists it without the secret', async () => {
      const auth = await bearer(MERCHANT);
      const created = await http()
        .post('/api/v1/merchant/api-keys')
        .set('Authorization', auth)
        .set('Origin', ORIGIN)
        .send({ name: '  Online store  ' })
        .expect(201);

      expect(created.headers['cache-control']).toBe('no-store');
      expect(created.body.apiKey).toMatch(/^sd_/);
      expect(created.body.name).toBe('Online store');
      expect(created.body).not.toHaveProperty('keyHash');

      const list = await http()
        .get('/api/v1/merchant/api-keys')
        .set('Authorization', auth)
        .expect(200);
      expect(list.body).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(created.body.apiKey);
      expect(list.body[0]).not.toHaveProperty('keyHash');
    });

    it('rejects an empty or unknown body field', async () => {
      const auth = await bearer(MERCHANT);
      for (const body of [
        { name: '   ' },
        { name: 'ok', merchantUserId: OTHER_MERCHANT },
      ]) {
        await http()
          .post('/api/v1/merchant/api-keys')
          .set('Authorization', auth)
          .set('Origin', ORIGIN)
          .send(body)
          .expect(400);
      }
    });

    it("returns 404 when revoking another merchant's key", async () => {
      await issueKey(OTHER_MERCHANT);
      const othersKeyId = [...db.apiKeys.values()][0].id as string;

      await http()
        .delete(`/api/v1/merchant/api-keys/${othersKeyId}`)
        .set('Authorization', await bearer(MERCHANT))
        .set('Origin', ORIGIN)
        .expect(404);
      expect(db.apiKeys.get(othersKeyId)!.revokedAt).toBeNull();
    });

    it('rejects a cross-site request from the browser', async () => {
      await http()
        .post('/api/v1/merchant/api-keys')
        .set('Authorization', await bearer(MERCHANT))
        .set('Origin', 'https://evil.example')
        .send({ name: 'Online store' })
        .expect(403);
    });
  });

  describe('X-API-Key authentication', () => {
    it('returns 401 without a key', async () => {
      await http().get('/api/v1/merchant-api/me').expect(401);
    });

    it('returns 401 for an unknown key', async () => {
      await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', 'sd_notarealkeyatall_000000000000000000000')
        .expect(401);
    });

    it('identifies the merchant for a valid key', async () => {
      const key = await issueKey();

      const res = await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', key)
        .expect(200);
      expect(res.body).toEqual({
        businessName: 'Lanka Gadgets',
        apiKeyPrefix: key.slice(0, 11),
      });
    });

    it('returns 401 once the key is revoked', async () => {
      const key = await issueKey();
      const keyId = [...db.apiKeys.values()][0].id as string;
      await http()
        .delete(`/api/v1/merchant/api-keys/${keyId}`)
        .set('Authorization', await bearer(MERCHANT))
        .set('Origin', ORIGIN)
        .expect(200);

      await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', key)
        .expect(401);
    });

    it('returns 403 when the merchant is no longer approved', async () => {
      const key = await issueKey();
      db.users.get(MERCHANT)!.approvalStatus = ApprovalStatus.REJECTED;

      await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', key)
        .expect(403);
    });

    it('limits each key to RATE_LIMIT requests a minute, with 429 and Retry-After', async () => {
      const key = await issueKey();
      for (let i = 0; i < RATE_LIMIT; i++) {
        await http()
          .get('/api/v1/merchant-api/me')
          .set('X-API-Key', key)
          .expect(200);
      }

      const res = await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', key)
        .expect(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(res.headers['ratelimit-remaining']).toBe('0');

      const otherKey = await issueKey(OTHER_MERCHANT);
      await http()
        .get('/api/v1/merchant-api/me')
        .set('X-API-Key', otherKey)
        .expect(200);
    });

    it('does not accept a browser session instead of a key', async () => {
      await http()
        .get('/api/v1/merchant-api/me')
        .set('Authorization', await bearer(MERCHANT))
        .expect(401);
    });
  });

  describe('POST /merchant-api/orders', () => {
    it('creates the order and its parcel, priced, with a parcel.created event', async () => {
      const key = await issueKey();

      const res = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(201);

      expect(res.body).toMatchObject({
        merchantOrderRef: 'LG-1001',
        status: 'CREATED',
        trackingNumber: expect.stringMatching(/^SD-[0-9A-F]{32}$/),
        deliveryFeeLkr: expect.any(Number),
        estimatedDeliveryDays: expect.any(Number),
      });

      const [savedOrder] = [...db.orders.values()];
      const [savedParcel] = [...db.parcels.values()];
      expect(savedOrder).toMatchObject({
        merchantUserId: MERCHANT,
        reference: 'LG-1001',
        source: 'API',
        trackingNumber: res.body.trackingNumber,
      });
      expect(savedParcel).toMatchObject({
        merchantOrderId: savedOrder.id,
        customerId: MERCHANT,
        senderName: 'Lanka Gadgets',
        status: 'CREATED',
        trackingNumber: res.body.trackingNumber,
      });
      expect(db.outbox).toHaveLength(1);
      expect(db.outbox[0]).toMatchObject({
        eventType: 'parcel.created',
        payload: expect.objectContaining({ merchantId: MERCHANT }),
      });
    });

    it('works without an Origin header (server-to-server)', async () => {
      const key = await issueKey();
      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(201);
    });

    it('returns 401 without a valid key and creates nothing', async () => {
      await http()
        .post('/api/v1/merchant-api/orders')
        .send(order())
        .expect(401);
      expect(db.orders.size).toBe(0);
    });

    it.each([
      ['a missing field', { recipientName: undefined }],
      ['a negative weight', { weightKg: -1 }],
      ['an unknown size', { size: 'HUGE' }],
      ['a bad phone number', { recipientPhone: 'call me' }],
      ['an unknown field', { merchantUserId: OTHER_MERCHANT }],
    ])('returns 422 for %s', async (_case, overrides) => {
      const key = await issueKey();

      const res = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order(overrides))
        .expect(422);
      expect(res.body.message).toEqual(expect.any(Array));
      expect(db.orders.size).toBe(0);
    });

    it('replays the first response for a retry with the same Idempotency-Key', async () => {
      const key = await issueKey();
      const send = () =>
        http()
          .post('/api/v1/merchant-api/orders')
          .set('X-API-Key', key)
          .set('Idempotency-Key', 'checkout-LG-1001')
          .send(order());

      const first = await send().expect(201);
      const retry = await send().expect(201);

      expect(retry.headers['idempotent-replayed']).toBe('true');
      expect(retry.body).toEqual(first.body);
      expect(db.orders.size).toBe(1);
    });

    it('forgets an Idempotency-Key after 24 hours, so it can be used again', async () => {
      const key = await issueKey();
      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .set('Idempotency-Key', 'old-key')
        .send(order())
        .expect(201);
      for (const row of db.idempotency.values()) {
        row.createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
      }

      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .set('Idempotency-Key', 'old-key')
        .send(order({ merchantOrderRef: 'LG-2002' }))
        .expect(201);
      expect(db.orders.size).toBe(2);
    });

    it('returns 422 when an Idempotency-Key is reused for a different order', async () => {
      const key = await issueKey();
      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .set('Idempotency-Key', 'same-key')
        .send(order())
        .expect(201);

      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .set('Idempotency-Key', 'same-key')
        .send(order({ merchantOrderRef: 'LG-1002' }))
        .expect(422);
      expect(db.orders.size).toBe(1);
    });

    it('returns 409 for a reused order reference', async () => {
      const key = await issueKey();
      const first = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(201);

      const again = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(409);
      expect(again.body.trackingNumber).toBe(first.body.trackingNumber);
    });

    it('lets two merchants use the same order reference', async () => {
      const mine = await issueKey(MERCHANT);
      const theirs = await issueKey(OTHER_MERCHANT);

      for (const key of [mine, theirs]) {
        await http()
          .post('/api/v1/merchant-api/orders')
          .set('X-API-Key', key)
          .send(order())
          .expect(201);
      }
    });
  });

  describe('POST /merchant/deliveries (portal Create delivery)', () => {
    // JSON drops undefined, so this sends the form without an order reference.
    const delivery = (overrides: Record<string, unknown> = {}) =>
      order({ merchantOrderRef: undefined, ...overrides });
    const postAs = async (id: string, body: object) =>
      http()
        .post('/api/v1/merchant/deliveries')
        .set('Authorization', await bearer(id))
        .set('Origin', ORIGIN)
        .send(body);

    it('books a delivery with source PORTAL and a made-up reference', async () => {
      const res = await postAs(MERCHANT, delivery());

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        merchantOrderRef: 'WEB-1001',
        status: 'CREATED',
        trackingNumber: expect.stringMatching(/^SD-[0-9A-F]{32}$/),
      });
      const [savedOrder] = [...db.orders.values()];
      const [savedParcel] = [...db.parcels.values()];
      expect(savedOrder).toMatchObject({
        source: 'PORTAL',
        merchantUserId: MERCHANT,
      });
      expect(savedParcel).toMatchObject({
        senderName: 'Lanka Gadgets',
        customerId: MERCHANT,
        status: 'CREATED',
      });
      expect(db.outbox[0]).toMatchObject({ eventType: 'parcel.created' });
    });

    it('books once when the same requestId is sent twice', async () => {
      const requestId = randomUUID();
      const first = await postAs(MERCHANT, delivery({ requestId }));
      const second = await postAs(MERCHANT, delivery({ requestId }));

      expect(second.status).toBe(201);
      expect(second.body).toEqual(first.body);
      expect(db.orders.size).toBe(1);
    });

    it('numbers made-up references WEB-1001, WEB-1002, … per merchant', async () => {
      await postAs(MERCHANT, delivery());
      const second = await postAs(
        MERCHANT,
        delivery({ recipientName: 'Second' }),
      );
      const otherShop = await postAs(OTHER_MERCHANT, delivery());

      expect(second.body.merchantOrderRef).toBe('WEB-1002');
      expect(otherShop.body.merchantOrderRef).toBe('WEB-1001');
    });

    it('keeps the reference the merchant typed, and refuses a duplicate', async () => {
      const first = await postAs(
        MERCHANT,
        delivery({ merchantOrderRef: 'SHOP-9' }),
      );
      expect(first.body.merchantOrderRef).toBe('SHOP-9');

      const again = await postAs(
        MERCHANT,
        delivery({ merchantOrderRef: 'SHOP-9' }),
      );
      expect(again.status).toBe(409);
    });

    it('rejects an invalid form with 400 and books nothing', async () => {
      const res = await postAs(
        MERCHANT,
        delivery({ weightKg: 0, size: 'HUGE' }),
      );

      expect(res.status).toBe(400);
      expect(db.orders.size).toBe(0);
    });

    it('is only for signed-in, approved merchants', async () => {
      await http()
        .post('/api/v1/merchant/deliveries')
        .send(delivery())
        .expect(401);
      expect((await postAs(CUSTOMER, delivery())).status).toBe(403);
      expect((await postAs(PENDING_MERCHANT, delivery())).status).toBe(403);
      expect(db.orders.size).toBe(0);
    });

    it('rejects a cross-site request from the browser', async () => {
      await http()
        .post('/api/v1/merchant/deliveries')
        .set('Authorization', await bearer(MERCHANT))
        .set('Origin', 'https://evil.example')
        .send(delivery())
        .expect(403);
    });
  });

  describe('GET /merchant-api/orders/:referenceOrId', () => {
    it('returns the order with its current parcel status', async () => {
      const key = await issueKey();
      const created = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(201);

      const res = await http()
        .get('/api/v1/merchant-api/orders/LG-1001')
        .set('X-API-Key', key)
        .expect(200);
      expect(res.body).toMatchObject({
        merchantOrderRef: 'LG-1001',
        trackingNumber: created.body.trackingNumber,
        status: 'CREATED',
      });
    });

    it('also finds the order by its orderId', async () => {
      const key = await issueKey();
      const created = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', key)
        .send(order())
        .expect(201);

      const res = await http()
        .get(`/api/v1/merchant-api/orders/${created.body.orderId as string}`)
        .set('X-API-Key', key)
        .expect(200);
      expect(res.body).toMatchObject({
        orderId: created.body.orderId,
        merchantOrderRef: 'LG-1001',
      });
    });

    it("returns 404 for another merchant's orderId", async () => {
      const theirs = await issueKey(OTHER_MERCHANT);
      const mine = await issueKey(MERCHANT);
      const created = await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', theirs)
        .send(order())
        .expect(201);

      await http()
        .get(`/api/v1/merchant-api/orders/${created.body.orderId as string}`)
        .set('X-API-Key', mine)
        .expect(404);
    });

    it("returns 404 for another merchant's order", async () => {
      const theirs = await issueKey(OTHER_MERCHANT);
      const mine = await issueKey(MERCHANT);
      await http()
        .post('/api/v1/merchant-api/orders')
        .set('X-API-Key', theirs)
        .send(order())
        .expect(201);

      await http()
        .get('/api/v1/merchant-api/orders/LG-1001')
        .set('X-API-Key', mine)
        .expect(404);
    });
  });
});
