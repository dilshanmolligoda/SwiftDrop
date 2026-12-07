import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { isPublicTrackingNumber } from '../../parcels/parcel-tracking-number.js';
import type { PublicTrackingResponse } from '../domain/parcel.types.js';
import { PublicParcelReader } from '../ports/parcel-reader.port.js';
import { mergeParcelEvents } from '../domain/parcel-events.js';

@Injectable()
export class PublicParcelReaderAdapter extends PublicParcelReader {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findPublicParcel(
    trackingNumber: string,
  ): Promise<PublicTrackingResponse | null> {
    // Enforce eligibility here as well as in the service, before any DB query.
    if (!isPublicTrackingNumber(trackingNumber)) return null;
    return this.readPublicParcel({ trackingNumber });
  }

  findSharedParcel(parcelId: string): Promise<PublicTrackingResponse | null> {
    return this.readPublicParcel({ id: parcelId });
  }

  private async readPublicParcel(
    where: { trackingNumber: string } | { id: string },
  ): Promise<PublicTrackingResponse | null> {
    const parcel = await this.prisma.parcel.findUnique({
      where,
      select: {
        trackingNumber: true,
        status: true,
        updatedAt: true,
        recipientName: true,
        recipientAddress: true,
        packageSize: true,
        weightKg: true,
        merchantOrder: { select: { reference: true } },
        statusHistory: {
          select: { status: true, createdAt: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        statusEvents: {
          select: { status: true, createdAt: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!parcel) return null;
    const history = mergeParcelEvents(
      parcel.statusHistory,
      parcel.statusEvents,
    );
    const orderRef = parcel.merchantOrder?.reference;
    if (parcel.weightKg == null) {
      throw new InternalServerErrorException(
        'Unable to read public parcel details',
      );
    }
    const weightKg = Number(parcel.weightKg);
    if (!Number.isFinite(weightKg)) {
      throw new InternalServerErrorException(
        'Unable to read public parcel details',
      );
    }
    return {
      trackingNumber: parcel.trackingNumber,
      status: parcel.status,
      updatedAt: parcel.updatedAt.toISOString(),
      ...(orderRef === undefined ? {} : { orderRef }),
      recipientName: parcel.recipientName,
      destination: parcel.recipientAddress,
      packageSize: parcel.packageSize,
      weightKg,
      history,
    };
  }
}
