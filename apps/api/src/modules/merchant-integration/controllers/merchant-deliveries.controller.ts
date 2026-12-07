import { Body, Controller, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Role } from '../../../generated/prisma/enums.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../auth/decorators/current-user.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import { CreateMerchantDeliveryDto } from '../dto/create-merchant-api-order.dto.js';
import {
  MerchantApiOrdersService,
  type CreatedMerchantApiOrder,
} from '../services/merchant-api-orders.service.js';

/**
 * The portal's Create delivery page. A signed-in, approved merchant books a
 * delivery by hand; it is stored exactly like an API order, with source PORTAL.
 * The fee quote shown before booking comes from POST /pricing/estimate.
 */
@Roles(Role.MERCHANT)
@Controller('merchant/deliveries')
export class MerchantDeliveriesController {
  constructor(private readonly orders: MerchantApiOrdersService) {}

  @Post()
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateMerchantDeliveryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CreatedMerchantApiOrder> {
    const result = await this.orders.createPortalDelivery(user.id, dto);
    res.status(result.statusCode);
    return result.body;
  }
}
