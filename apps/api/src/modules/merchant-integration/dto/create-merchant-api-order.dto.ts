import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PackageSize } from '../../../generated/prisma/enums.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Heaviest parcel the merchant API accepts. */
export const MAX_ORDER_WEIGHT_KG = 100;

/** Allowed shape of a merchant's own order number. */
const ORDER_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._\-/#]*$/;
const ORDER_REF_MESSAGE =
  'merchantOrderRef may contain letters, digits and . _ - / # and must start with a letter or digit';

/**
 * The delivery details shared by the merchant API and the portal's
 * Create delivery page: pickup, recipient and parcel.
 */
export abstract class MerchantDeliveryFields {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'recipientName is required' })
  @MaxLength(120)
  recipientName!: string;

  @Transform(trim)
  @IsString()
  @Matches(/^\+?[0-9][0-9 ()-]{6,19}$/, {
    message: 'recipientPhone must be a phone number, e.g. +94 77 123 4567',
  })
  recipientPhone!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'pickupAddress is required' })
  @MaxLength(300)
  pickupAddress!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'dropoffAddress is required' })
  @MaxLength(300)
  dropoffAddress!: string;

  @IsNumber(
    { allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 },
    { message: 'weightKg must be a number with at most 2 decimals' },
  )
  @Min(0.1)
  @Max(MAX_ORDER_WEIGHT_KG)
  weightKg!: number;

  @IsEnum(PackageSize, { message: 'size must be SMALL, MEDIUM or LARGE' })
  size!: PackageSize;

  /** Delivery instructions for the courier. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  notes?: string;
}

/**
 * Body of POST /merchant-api/orders, sent by the merchant's own system.
 * Field names match tools/mock-merchant, the reference client.
 */
export class CreateMerchantApiOrderDto extends MerchantDeliveryFields {
  /** The merchant's own order number. Unique per merchant. */
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'merchantOrderRef is required' })
  @MaxLength(64)
  @Matches(ORDER_REF_PATTERN, { message: ORDER_REF_MESSAGE })
  merchantOrderRef!: string;
}

/**
 * Body of POST /merchant/deliveries, sent by the portal's Create delivery page.
 * The order reference is optional; SwiftDrop makes one when it is left out.
 */
export class CreateMerchantDeliveryDto extends MerchantDeliveryFields {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  @Matches(ORDER_REF_PATTERN, { message: ORDER_REF_MESSAGE })
  merchantOrderRef?: string;

  /**
   * Random id the page makes once per form, so a double click or a retry
   * after a network error cannot book the same delivery twice.
   */
  @IsOptional()
  @IsUUID('4', { message: 'requestId must be a UUID' })
  requestId?: string;
}
