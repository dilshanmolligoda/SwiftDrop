import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  projectBuyerTracking,
  projectPublicTracking,
} from '../domain/parcel-projections.js';
import type {
  BuyerTrackingResponse,
  PublicTrackingResponse,
} from '../domain/parcel.types.js';
import { normalizeTrackingNumber } from '../domain/tracking-number.js';
import { PublicParcelReader } from '../ports/parcel-reader.port.js';
import { isPublicTrackingNumber } from '../../parcels/parcel-tracking-number.js';
import { BuyerTrackingLinkService } from './buyer-tracking-link.service.js';

/** Separate from private customer lookups; legacy identifiers are never public. */
@Injectable()
export class PublicTrackingService {
  constructor(
    @Inject(PublicParcelReader) private readonly reader: PublicParcelReader,
    private readonly buyerTrackingLinks: BuyerTrackingLinkService,
  ) {}

  async getPublicTracking(number: unknown): Promise<PublicTrackingResponse> {
    const trackingNumber = normalizeTrackingNumber(number);
    if (!isPublicTrackingNumber(trackingNumber)) {
      throw new NotFoundException('Parcel not found');
    }
    const parcel = await this.reader.findPublicParcel(trackingNumber);
    if (!parcel || parcel.trackingNumber !== trackingNumber) {
      throw new NotFoundException('Parcel not found');
    }
    return projectPublicTracking(parcel);
  }

  async getSharedTracking(token: unknown): Promise<BuyerTrackingResponse> {
    const buyerLink = this.buyerTrackingLinks.resolve(token);
    if (!buyerLink) {
      throw new NotFoundException('Parcel not found');
    }

    const parcel = await this.reader.findSharedParcel(buyerLink.parcelId);
    if (!parcel) {
      throw new NotFoundException('Parcel not found');
    }
    const buyerTracking = projectBuyerTracking(parcel);
    return buyerTracking.orderRef !== undefined
      ? buyerTracking
      : { ...buyerTracking, orderRef: buyerLink.orderRef };
  }
}
