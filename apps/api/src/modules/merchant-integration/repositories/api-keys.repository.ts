import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { ApiKey } from '../../../generated/prisma/client.js';
import type { ApprovalStatus, Role } from '../../../generated/prisma/enums.js';

export interface CreateApiKeyData {
  merchantUserId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
}

/** An API key with the account that owns it, for authenticating requests. */
export interface ApiKeyWithOwner extends ApiKey {
  merchant: {
    id: string;
    fullName: string;
    role: Role;
    isActive: boolean;
    approvalStatus: ApprovalStatus;
    merchantProfile: { businessName: string } | null;
  };
}

@Injectable()
export class ApiKeysRepository {
  constructor(private readonly prisma: PrismaService) {}

  countActive(merchantUserId: string): Promise<number> {
    return this.prisma.apiKey.count({
      where: { merchantUserId, revokedAt: null },
    });
  }

  create(data: CreateApiKeyData): Promise<ApiKey> {
    return this.prisma.apiKey.create({ data });
  }

  listByMerchant(merchantUserId: string): Promise<ApiKey[]> {
    return this.prisma.apiKey.findMany({
      where: { merchantUserId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Scoped to the merchant, so one merchant can never load another's key. */
  findByIdForMerchant(
    id: string,
    merchantUserId: string,
  ): Promise<ApiKey | null> {
    return this.prisma.apiKey.findFirst({ where: { id, merchantUserId } });
  }

  revoke(id: string, revokedAt: Date): Promise<ApiKey> {
    return this.prisma.apiKey.update({
      where: { id },
      data: { revokedAt },
    });
  }

  findByPrefixWithOwner(keyPrefix: string): Promise<ApiKeyWithOwner | null> {
    return this.prisma.apiKey.findUnique({
      where: { keyPrefix },
      include: {
        merchant: {
          select: {
            id: true,
            fullName: true,
            role: true,
            isActive: true,
            approvalStatus: true,
            merchantProfile: { select: { businessName: true } },
          },
        },
      },
    });
  }

  async touchLastUsed(id: string, usedAt: Date): Promise<void> {
    await this.prisma.apiKey.update({
      where: { id },
      data: { lastUsedAt: usedAt },
    });
  }
}
