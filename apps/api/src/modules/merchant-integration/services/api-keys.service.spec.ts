import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApprovalStatus, Role } from '../../../generated/prisma/enums.js';
import type { MerchantSettingsService } from '../../merchant-settings/merchant-settings.service.js';
import { API_KEY_PREFIX, hashApiKey } from '../domain/api-key.js';
import type {
  ApiKeyWithOwner,
  ApiKeysRepository,
} from '../repositories/api-keys.repository.js';
import { ApiKeysService, MAX_ACTIVE_API_KEYS } from './api-keys.service.js';

const PEPPER = 'unit-test-pepper';
const MERCHANT_ID = 'merchant-user-1';

function keyRecord(overrides: Partial<ApiKeyWithOwner> = {}): ApiKeyWithOwner {
  return {
    id: 'key-1',
    merchantUserId: MERCHANT_ID,
    name: 'Online store',
    keyPrefix: 'sd_abcdefgh',
    keyHash: 'unused',
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    merchant: {
      id: MERCHANT_ID,
      fullName: 'Kasun Silva',
      role: Role.MERCHANT,
      isActive: true,
      approvalStatus: ApprovalStatus.APPROVED,
      merchantProfile: { businessName: 'Lanka Gadgets' },
    },
    ...overrides,
  };
}

describe('ApiKeysService', () => {
  let repository: jest.Mocked<
    Pick<
      ApiKeysRepository,
      | 'countActive'
      | 'create'
      | 'listByMerchant'
      | 'findByIdForMerchant'
      | 'revoke'
      | 'findByPrefixWithOwner'
      | 'touchLastUsed'
    >
  >;
  let notifyApiKeyUpdated: jest.Mock;
  let pepper: string | undefined;
  let service: ApiKeysService;

  beforeAll(() => {
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    pepper = PEPPER;
    repository = {
      countActive: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockImplementation((data: Record<string, string>) =>
        Promise.resolve({
          id: 'key-1',
          ...data,
          lastUsedAt: null,
          revokedAt: null,
          createdAt: new Date(),
        }),
      ),
      listByMerchant: jest.fn(),
      findByIdForMerchant: jest.fn(),
      revoke: jest.fn(),
      findByPrefixWithOwner: jest.fn(),
      touchLastUsed: jest.fn().mockResolvedValue(undefined),
    };
    notifyApiKeyUpdated = jest.fn().mockResolvedValue(undefined);
    const config = { get: jest.fn(() => pepper) } as unknown as ConfigService;
    service = new ApiKeysService(
      repository as unknown as ApiKeysRepository,
      config,
      { notifyApiKeyUpdated } as unknown as MerchantSettingsService,
    );
  });

  describe('create', () => {
    it('returns the full key once and stores only its peppered hash', async () => {
      const created = await service.create(MERCHANT_ID, 'Online store');

      expect(created.apiKey.startsWith(API_KEY_PREFIX)).toBe(true);
      expect(created.apiKey.startsWith(created.keyPrefix)).toBe(true);

      const stored = repository.create.mock.calls[0][0];
      expect(stored).toEqual({
        merchantUserId: MERCHANT_ID,
        name: 'Online store',
        keyPrefix: created.keyPrefix,
        keyHash: hashApiKey(created.apiKey, PEPPER),
      });
      expect(JSON.stringify(stored)).not.toContain(created.apiKey);
    });

    it('notifies the merchant that a key was issued, by prefix only', async () => {
      const created = await service.create(MERCHANT_ID, 'Online store');

      expect(notifyApiKeyUpdated).toHaveBeenCalledWith(
        MERCHANT_ID,
        'issued',
        created.keyPrefix,
      );
      expect(JSON.stringify(notifyApiKeyUpdated.mock.calls)).not.toContain(
        created.apiKey,
      );
    });

    it('still returns the key when the notification fails', async () => {
      notifyApiKeyUpdated.mockRejectedValue(new Error('mail server down'));

      await expect(
        service.create(MERCHANT_ID, 'Online store'),
      ).resolves.toHaveProperty('apiKey');
    });

    it('rejects a merchant who already has the maximum number of active keys', async () => {
      repository.countActive.mockResolvedValue(MAX_ACTIVE_API_KEYS);

      await expect(service.create(MERCHANT_ID, 'One too many')).rejects.toThrow(
        ConflictException,
      );
      expect(repository.create).not.toHaveBeenCalled();
    });

    it('retries with a new key when the lookup prefix collides', async () => {
      repository.create.mockRejectedValueOnce({ code: 'P2002' });

      const created = await service.create(MERCHANT_ID, 'Online store');

      expect(repository.create).toHaveBeenCalledTimes(2);
      expect(created.apiKey).toBeDefined();
    });

    it.each([undefined, '', '<change-me-long-random>'])(
      'returns 503 when API_KEY_PEPPER is %p',
      async (value) => {
        pepper = value;
        await expect(
          service.create(MERCHANT_ID, 'Online store'),
        ).rejects.toThrow(ServiceUnavailableException);
      },
    );
  });

  describe('list', () => {
    it('never exposes the hash or the full key', async () => {
      repository.listByMerchant.mockResolvedValue([
        keyRecord({ keyHash: 'secret-hash' }),
      ]);

      const keys = await service.list(MERCHANT_ID);

      expect(keys).toHaveLength(1);
      expect(keys[0]).not.toHaveProperty('keyHash');
      expect(keys[0]).not.toHaveProperty('apiKey');
      expect(keys[0].keyPrefix).toBe('sd_abcdefgh');
    });
  });

  describe('revoke', () => {
    it('only looks up keys belonging to the signed-in merchant', async () => {
      repository.findByIdForMerchant.mockResolvedValue(null);

      await expect(
        service.revoke(MERCHANT_ID, 'someone-elses-key'),
      ).rejects.toThrow(NotFoundException);
      expect(repository.findByIdForMerchant).toHaveBeenCalledWith(
        'someone-elses-key',
        MERCHANT_ID,
      );
      expect(repository.revoke).not.toHaveBeenCalled();
    });

    it('sets revokedAt on an active key and notifies the merchant', async () => {
      repository.findByIdForMerchant.mockResolvedValue(keyRecord());
      repository.revoke.mockImplementation((id, revokedAt) =>
        Promise.resolve(keyRecord({ id, revokedAt })),
      );

      const result = await service.revoke(MERCHANT_ID, 'key-1');

      expect(result.revokedAt).toBeInstanceOf(Date);
      expect(notifyApiKeyUpdated).toHaveBeenCalledWith(
        MERCHANT_ID,
        'revoked',
        'sd_abcdefgh',
      );
    });

    it('is idempotent for an already revoked key', async () => {
      const revokedAt = new Date('2026-11-02T00:00:00Z');
      repository.findByIdForMerchant.mockResolvedValue(
        keyRecord({ revokedAt }),
      );

      const result = await service.revoke(MERCHANT_ID, 'key-1');

      expect(result.revokedAt).toEqual(revokedAt);
      expect(repository.revoke).not.toHaveBeenCalled();
      expect(notifyApiKeyUpdated).not.toHaveBeenCalled();
    });
  });

  describe('authenticate', () => {
    let plainKey: string;
    let record: ApiKeyWithOwner;

    beforeEach(async () => {
      plainKey = (await service.create(MERCHANT_ID, 'Online store')).apiKey;
      const stored = repository.create.mock.calls[0][0];
      record = keyRecord({
        keyPrefix: stored.keyPrefix,
        keyHash: stored.keyHash,
      });
      repository.findByPrefixWithOwner.mockResolvedValue(record);
    });

    it('resolves the merchant for a valid key and records its use', async () => {
      const principal = await service.authenticate(plainKey);

      expect(principal).toEqual({
        apiKeyId: 'key-1',
        keyPrefix: plainKey.slice(0, API_KEY_PREFIX.length + 8),
        merchantUserId: MERCHANT_ID,
        businessName: 'Lanka Gadgets',
      });
      expect(repository.touchLastUsed).toHaveBeenCalledWith(
        'key-1',
        expect.any(Date),
      );
    });

    it.each([null, { businessName: '  ' }])(
      'uses the account name when the business name is missing (%p)',
      async (merchantProfile) => {
        repository.findByPrefixWithOwner.mockResolvedValue({
          ...record,
          merchant: { ...record.merchant, merchantProfile },
        });

        const principal = await service.authenticate(plainKey);

        expect(principal.businessName).toBe('Kasun Silva');
      },
    );

    it.each([undefined, '', 'not-a-swiftdrop-key'])(
      'returns 401 for a missing or malformed key (%p)',
      async (value) => {
        await expect(service.authenticate(value)).rejects.toThrow(
          UnauthorizedException,
        );
        expect(repository.findByPrefixWithOwner).not.toHaveBeenCalled();
      },
    );

    it('returns 401 for an unknown key', async () => {
      repository.findByPrefixWithOwner.mockResolvedValue(null);
      await expect(service.authenticate(plainKey)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns 401 when the prefix matches but the secret part is wrong', async () => {
      const tampered = plainKey.slice(0, -4) + 'XXXX';
      await expect(service.authenticate(tampered)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('returns 401 for a revoked key', async () => {
      record.revokedAt = new Date();

      await expect(service.authenticate(plainKey)).rejects.toThrow(
        'API key has been revoked',
      );
    });

    it.each([ApprovalStatus.PENDING, ApprovalStatus.REJECTED])(
      'returns 403 when the merchant is %s',
      async (approvalStatus) => {
        record.merchant.approvalStatus = approvalStatus;

        await expect(service.authenticate(plainKey)).rejects.toThrow(
          ForbiddenException,
        );
      },
    );

    it('returns 403 when the merchant account is inactive', async () => {
      record.merchant.isActive = false;

      await expect(service.authenticate(plainKey)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('returns 403 when the key belongs to an account that is no longer a merchant', async () => {
      record.merchant.role = Role.CUSTOMER;

      await expect(service.authenticate(plainKey)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('still authenticates when recording last use fails', async () => {
      repository.touchLastUsed.mockRejectedValue(new Error('db busy'));

      await expect(service.authenticate(plainKey)).resolves.toMatchObject({
        merchantUserId: MERCHANT_ID,
      });
    });
  });
});
