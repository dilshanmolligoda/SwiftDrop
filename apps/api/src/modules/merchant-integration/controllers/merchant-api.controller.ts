import {
  Body,
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  Post,
  Res,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../auth/decorators/public.decorator.js';
import { CurrentMerchant } from '../decorators/current-merchant.decorator.js';
import { CreateMerchantApiOrderDto } from '../dto/create-merchant-api-order.dto.js';
import { ApiKeyGuard } from '../guards/api-key.guard.js';
import type { ApiKeyPrincipal } from '../services/api-keys.service.js';
import {
  MerchantApiOrdersService,
  type CreatedMerchantApiOrder,
  type MerchantApiOrderView,
} from '../services/merchant-api-orders.service.js';

/**
 * Validates the order body with 422 for invalid data, as documented in
 * docs/diagrams/sequence-merchant.md. The parameter is typed `unknown` below
 * so the global pipe (400) skips it and this pipe does the validation.
 */
const orderBodyPipe = new ValidationPipe({
  expectedType: CreateMerchantApiOrderDto,
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
});

/**
 * Server-to-server API for merchant systems, authenticated with X-API-Key
 * instead of the browser session (so no cookies and no CSRF check apply).
 */
@Public()
@UseGuards(ApiKeyGuard)
@Controller('merchant-api')
export class MerchantApiController {
  constructor(private readonly orders: MerchantApiOrdersService) {}

  /** Lets a merchant confirm their key works before sending orders. */
  @Get('me')
  whoAmI(@CurrentMerchant() merchant: ApiKeyPrincipal) {
    return {
      businessName: merchant.businessName,
      apiKeyPrefix: merchant.keyPrefix,
    };
  }

  /** Books a delivery. Send an Idempotency-Key so a retried request never creates a duplicate. */
  @Post('orders')
  async createOrder(
    @CurrentMerchant() merchant: ApiKeyPrincipal,
    @Body(orderBodyPipe) body: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreatedMerchantApiOrder> {
    const result = await this.orders.createOrder(
      merchant,
      body as CreateMerchantApiOrderDto,
      idempotencyKey,
    );
    res.status(result.statusCode);
    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return result.body;
  }

  /** Current status of one of this merchant's orders, by the merchant's own reference. */
  @Get('orders/:merchantOrderRef')
  getOrder(
    @CurrentMerchant() merchant: ApiKeyPrincipal,
    @Param('merchantOrderRef') merchantOrderRef: string,
  ): Promise<MerchantApiOrderView> {
    return this.orders.getOrder(merchant, merchantOrderRef);
  }
}
