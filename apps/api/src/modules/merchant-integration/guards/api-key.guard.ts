import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiKeyRateLimiter } from '../services/api-key-rate-limiter.js';
import {
  ApiKeysService,
  type ApiKeyPrincipal,
} from '../services/api-keys.service.js';

export const API_KEY_HEADER = 'x-api-key';

export type RequestWithMerchant = Request & { merchant?: ApiKeyPrincipal };

/**
 * Authenticates merchant systems by the X-API-Key header, applies the per-key
 * rate limit (429 with Retry-After) and attaches the merchant to the request.
 * Use together with @Public(), so the browser JWT guards are skipped for these
 * server-to-server routes.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly apiKeysService: ApiKeysService,
    private readonly rateLimiter: ApiKeyRateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithMerchant>();
    const response = http.getResponse<Response>();
    const header = request.headers[API_KEY_HEADER];
    const plainKey = (Array.isArray(header) ? header[0] : header)?.trim();

    const merchant = await this.apiKeysService.authenticate(plainKey);

    const rate = this.rateLimiter.consume(merchant.apiKeyId);
    response.setHeader('RateLimit-Limit', rate.limit);
    response.setHeader('RateLimit-Remaining', rate.remaining);
    response.setHeader('RateLimit-Reset', rate.resetSeconds);
    if (!rate.allowed) {
      response.setHeader('Retry-After', rate.resetSeconds);
      throw new HttpException(
        `Too many requests for this API key. Try again in ${rate.resetSeconds} seconds.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    request.merchant = merchant;
    return true;
  }
}
