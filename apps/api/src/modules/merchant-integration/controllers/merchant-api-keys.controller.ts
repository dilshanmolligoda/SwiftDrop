import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { Role } from '../../../generated/prisma/enums.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../auth/decorators/current-user.decorator.js';
import { Roles } from '../../auth/decorators/roles.decorator.js';
import { CreateApiKeyDto } from '../dto/create-api-key.dto.js';
import {
  ApiKeysService,
  type ApiKeySummary,
  type CreatedApiKey,
} from '../services/api-keys.service.js';

/**
 * A signed-in, approved merchant manages their own API keys. The merchant is
 * always the authenticated user; no merchant ID is taken from the request.
 */
@Roles(Role.MERCHANT)
@Controller('merchant/api-keys')
export class MerchantApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  /** The response contains the full key, shown once. Never cache it. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateApiKeyDto,
  ): Promise<CreatedApiKey> {
    return this.apiKeysService.create(user.id, dto.name);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<ApiKeySummary[]> {
    return this.apiKeysService.list(user.id);
  }

  @Delete(':id')
  revoke(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiKeySummary> {
    return this.apiKeysService.revoke(user.id, id);
  }
}
