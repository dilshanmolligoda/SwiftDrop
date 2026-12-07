import { Module } from '@nestjs/common';
import { OutboxModule } from '../../infrastructure/outbox/outbox.module.js';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module.js';
import { MerchantSettingsModule } from '../merchant-settings/merchant-settings.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { MerchantApiKeysController } from './controllers/merchant-api-keys.controller.js';
import { MerchantApiController } from './controllers/merchant-api.controller.js';
import { MerchantDeliveriesController } from './controllers/merchant-deliveries.controller.js';
import { ApiKeyGuard } from './guards/api-key.guard.js';
import { ApiKeysRepository } from './repositories/api-keys.repository.js';
import { MerchantApiOrdersRepository } from './repositories/merchant-api-orders.repository.js';
import { ApiKeyRateLimiter } from './services/api-key-rate-limiter.js';
import { ApiKeysService } from './services/api-keys.service.js';
import { MerchantApiOrdersService } from './services/merchant-api-orders.service.js';

/**
 * Merchant Integration: API keys for merchant systems and the X-API-Key
 * merchant API (programmatic order creation), plus the portal's Create
 * delivery endpoint, which books orders the same way. Status webhooks for these
 * orders are sent by the worker (merchant-webhooks module + apps/worker).
 */
@Module({
  imports: [MerchantSettingsModule, OutboxModule, PricingModule, PrismaModule],
  controllers: [
    MerchantApiKeysController,
    MerchantApiController,
    MerchantDeliveriesController,
  ],
  providers: [
    ApiKeysRepository,
    ApiKeysService,
    ApiKeyGuard,
    // Default limit; the factory keeps Nest from injecting the constructor's options.
    { provide: ApiKeyRateLimiter, useFactory: () => new ApiKeyRateLimiter() },
    MerchantApiOrdersRepository,
    MerchantApiOrdersService,
  ],
  exports: [ApiKeysService, ApiKeyGuard],
})
export class MerchantIntegrationModule {}
