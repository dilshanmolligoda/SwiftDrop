import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { PasswordService } from '../auth/password.service.js';
import { EmailService } from '../email/email.service.js';
import {
  NotificationChannel,
  NotificationStatus,
} from '../../generated/prisma/enums.js';
import type { UpdateMerchantContactDto } from './dto/update-contact.dto.js';
import type { ChangeMerchantPasswordDto } from './dto/change-password.dto.js';
import type { UpdateMerchantNotificationsDto } from './dto/update-notifications.dto.js';
import type { UpdateMerchantPreferencesDto } from './dto/update-preferences.dto.js';
import type { UpdateTwoFactorDto } from './dto/update-two-factor.dto.js';
import type { RequestMerchantBusinessUpdateDto } from './dto/request-business-update.dto.js';

@Injectable()
export class MerchantSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly emailService: EmailService,
  ) {}

  async getSettings(merchantUserId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: merchantUserId },
      include: { merchantProfile: true },
    });
    if (!user) {
      throw new NotFoundException('Merchant settings not found');
    }

    const profile = user.merchantProfile;
    return {
      /** Account approval, also sent when there is no business profile yet. */
      approved: user.approvalStatus === 'APPROVED',
      /** Null until the merchant has a business profile (e.g. seeded demo accounts). */
      businessProfile: profile
        ? {
            businessName: profile.businessName,
            registrationNumber: profile.registrationNumber,
            businessAddress: profile.businessAddress,
            website: profile.website,
            businessType: profile.businessType,
            approved: user.approvalStatus === 'APPROVED',
          }
        : null,
      contactDetails: {
        fullName: user.fullName,
        phoneNumber: user.phoneNumber,
        emailAddress: user.email,
      },
      security: {
        twoFactorEnabled: user.twoFactorEnabled,
        isGoogleLinked: Boolean(user.googleSubject),
      },
      notifications: {
        deliveryStatusUpdates: user.deliveryStatusNotifications,
        failedDeliveries: user.failedDeliveryNotifications,
        storeConnectionIssues: user.storeConnectionNotifications,
      },
      preferences: {
        language: user.language,
        timeZone: user.timeZone,
      },
    };
  }

  async updateContact(merchantUserId: string, dto: UpdateMerchantContactDto) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing && existing.id !== merchantUserId) {
      throw new ConflictException('Email address is already in use');
    }

    const user = await this.prisma.user.update({
      where: { id: merchantUserId },
      data: {
        fullName: dto.fullName.trim(),
        phoneNumber: dto.phoneNumber?.trim() || null,
        email: normalizedEmail,
      },
    });

    return {
      fullName: user.fullName,
      phoneNumber: user.phoneNumber,
      emailAddress: user.email,
    };
  }

  async changePassword(merchantUserId: string, dto: ChangeMerchantPasswordDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: merchantUserId },
    });
    if (!user?.passwordHash) {
      throw new BadRequestException(
        'Password change is unavailable for this account',
      );
    }

    const isValid = await this.passwordService.verify(
      dto.currentPassword,
      user.passwordHash,
    );
    if (!isValid) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    await this.prisma.user.update({
      where: { id: merchantUserId },
      data: {
        passwordHash: await this.passwordService.hash(dto.newPassword),
        updatedAt: new Date(),
      },
    });

    return { message: 'Password changed successfully' };
  }

  async updateNotifications(
    merchantUserId: string,
    dto: UpdateMerchantNotificationsDto,
  ) {
    await this.prisma.user.update({
      where: { id: merchantUserId },
      data: {
        deliveryStatusNotifications: dto.deliveryStatusUpdates,
        failedDeliveryNotifications: dto.failedDeliveries,
        storeConnectionNotifications: dto.storeConnectionIssues,
      },
    });

    const eventId = randomUUID();
    await this.prisma.notification.create({
      data: {
        eventId,
        channel: NotificationChannel.IN_APP,
        recipientUserId: merchantUserId,
        template: 'preferences_updated',
        title: 'Preferences updated',
        description: 'Your notification preferences have been saved.',
        status: NotificationStatus.SENT,
        sentAt: new Date(),
      },
    });

    return dto;
  }

  async updatePreferences(
    merchantUserId: string,
    dto: UpdateMerchantPreferencesDto,
  ) {
    await this.prisma.user.update({
      where: { id: merchantUserId },
      data: {
        language: dto.language,
        timeZone: dto.timeZone,
      },
    });
    return dto;
  }

  async updateTwoFactor(merchantUserId: string, dto: UpdateTwoFactorDto) {
    await this.prisma.user.update({
      where: { id: merchantUserId },
      data: { twoFactorEnabled: dto.enabled },
    });
    return {
      twoFactorEnabled: dto.enabled,
      message: dto.enabled
        ? 'Two-step verification enabled'
        : 'Two-step verification disabled',
    };
  }

  async requestBusinessUpdate(
    merchantUserId: string,
    dto: RequestMerchantBusinessUpdateDto,
  ) {
    if (
      !Object.values(dto).some(
        (value) => typeof value === 'string' && value.trim(),
      )
    ) {
      throw new BadRequestException(
        'At least one business update field is required',
      );
    }
    const request = await this.prisma.merchantBusinessUpdateRequest.create({
      data: {
        merchantUserId,
        businessName: dto.businessName?.trim() || null,
        businessAddress: dto.businessAddress?.trim() || null,
        businessType: dto.businessType?.trim() || null,
        registrationNumber: dto.registrationNumber?.trim() || null,
        website: dto.website?.trim() || null,
      },
    });
    return {
      id: request.id,
      status: request.status,
      submittedAt: request.createdAt,
    };
  }

  async listBusinessUpdateRequests(merchantUserId: string) {
    return this.prisma.merchantBusinessUpdateRequest.findMany({
      where: { merchantUserId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        businessName: true,
        businessAddress: true,
        businessType: true,
        registrationNumber: true,
        website: true,
        status: true,
        createdAt: true,
        reviewedAt: true,
        rejectionReason: true,
      },
    });
  }

  async getVerificationDocuments(merchantUserId: string) {
    const profile = await this.prisma.merchantProfile.findUnique({
      where: { userId: merchantUserId },
    });
    if (!profile) {
      throw new NotFoundException('Merchant profile not found');
    }

    return {
      approved:
        (
          await this.prisma.user.findUnique({
            where: { id: merchantUserId },
            select: { approvalStatus: true },
          })
        )?.approvalStatus === 'APPROVED',
      documents: [],
    };
  }

  async notifyApiKeyUpdated(
    merchantUserId: string,
    action: 'issued' | 'revoked',
    keyPrefix: string,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: merchantUserId },
    });
    if (!user) {
      throw new NotFoundException('Merchant not found');
    }

    try {
      await this.emailService.sendMerchantApiKeyUpdatedEmail(
        user.email,
        user.fullName,
        action,
        keyPrefix,
      );
    } catch {
      // Non-blocking email dispatch
    }

    const actionText = action === 'issued' ? 'issued' : 'revoked';
    const description = `A new API key (prefix: ${keyPrefix}) was ${actionText} on your merchant account.`;
    const eventId = randomUUID();

    await this.prisma.notification.createMany({
      data: [
        {
          eventId,
          channel: NotificationChannel.EMAIL,
          recipientUserId: user.id,
          template: 'merchant_api_key_updated',
          title: 'API key settings updated',
          description,
          status: NotificationStatus.SENT,
          sentAt: new Date(),
        },
        {
          eventId,
          channel: NotificationChannel.IN_APP,
          recipientUserId: user.id,
          template: 'merchant_api_key_updated',
          title: 'API key settings updated',
          description,
          status: NotificationStatus.SENT,
          sentAt: new Date(),
        },
      ],
      skipDuplicates: true,
    });

    return {
      message: 'API key notification processed',
      action,
      keyPrefix,
    };
  }
}
