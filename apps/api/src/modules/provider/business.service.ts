import { Inject, Injectable } from '@nestjs/common';
import {
  AppError,
  audit,
  isUnique,
  notFound,
  sniffFile,
  withTx,
  type Db,
  type StorageAdapter,
  type Tx,
} from '@kramik/server';
import type { Checklist, EvidenceKind, ProviderBusinessView, WeeklyHours } from '@kramik/shared';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { AccessService } from '../../common/access.service';
import { DB, STORAGE } from '../../common/tokens';
import type { UploadedFileData } from '../../common/http';

export interface BranchDetails {
  name: string;
  addressLine: string;
  locality: string;
  city: string;
  pinCode: string;
  lat: number;
  lng: number;
  contactPhone: string | null;
}
const slugify = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50) || 'business'
  }-${randomBytes(3).toString('hex')}`;
/** Statuses in which the owner may submit for review. */
const SUBMITTABLE = ['DRAFT', 'REJECTED', 'REVERIFY'];
const MAX_UNVERIFIED = 5;

@Injectable()
export class BusinessService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    private readonly access: AccessService,
  ) {}

  async insertBranch(tx: Tx, businessId: string, d: BranchDetails, active: boolean) {
    const id = randomUUID();
    await tx.$executeRaw`
      INSERT INTO branches (id, business_id, name, address_line, locality, city, pin_code, location, contact_phone, opening_rules, active, updated_at)
      VALUES (${id}::uuid, ${businessId}::uuid, ${d.name}, ${d.addressLine}, ${d.locality}, ${d.city}, ${d.pinCode},
        ST_SetSRID(ST_MakePoint(${d.lng}, ${d.lat}), 4326)::geography, ${d.contactPhone}, '{}'::jsonb, ${active}, now())`;
    return id;
  }

  async create(
    userId: string,
    input: { name: string; categorySlug: string; description: string | null; branch: BranchDetails },
    traceId: string,
  ) {
    const category = await this.db.category.findUnique({ where: { slug: input.categorySlug } });
    if (!category || category.status === 'DISABLED')
      throw new AppError('VALIDATION_FAILED', 'Choose a category', {
        fieldErrors: { categorySlug: ['Choose a category'] },
      });
    return withTx(this.db, async (tx) => {
      // Lock the user so parallel requests cannot exceed the limit.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const open = await tx.business.count({
        where: { ownerId: userId, verificationStatus: { not: 'VERIFIED' } },
      });
      if (open >= MAX_UNVERIFIED)
        throw new AppError('CONFLICT', 'Finish or verify your existing businesses before adding another');
      const role = await tx.role.findUniqueOrThrow({ where: { key: 'owner' } });
      const business = await tx.business.create({
        data: {
          ownerId: userId,
          categoryId: category.id,
          name: input.name,
          slug: slugify(input.name),
          description: input.description,
        },
      });
      await tx.membership.create({ data: { userId, roleId: role.id, businessId: business.id } });
      await tx.verificationCase.create({ data: { businessId: business.id, status: 'DRAFT' } });
      const branchId = await this.insertBranch(tx, business.id, input.branch, true);
      await audit(tx, {
        actorId: userId,
        action: 'business.created',
        targetType: 'business',
        targetId: business.id,
        businessId: business.id,
        branchId,
        traceId,
      });
      return { businessId: business.id, branchId };
    });
  }

  /** What a reviewer needs before a decision. Computed from stored data, for the branches under review. */
  async checklist(db: Db | Tx, businessId: string): Promise<Checklist> {
    const b = await db.business.findUniqueOrThrow({
      where: { id: businessId },
      include: {
        category: true,
        branchs: {
          include: {
            services: {
              where: { status: 'ACTIVE', serviceVersions: { some: { active: true } } },
              select: { id: true },
            },
            resources: {
              where: { status: 'ACTIVE' },
              select: {
                resourceServices: { where: { service: { status: 'ACTIVE' } }, take: 1 },
                shifts: { where: { endAt: { gt: new Date() } }, take: 1 },
              },
            },
          },
        },
        verificationCases: { select: { verificationEvidences: { select: { kind: true } } } },
      },
    });
    const kinds = new Set(b.verificationCases.flatMap((c) => c.verificationEvidences.map((e) => e.kind)));
    // For an already verified business, only the new (inactive) branches are under review.
    const branches = b.verificationStatus === 'VERIFIED' ? b.branchs.filter((x) => !x.active) : b.branchs;
    const every = (test: (x: (typeof branches)[number]) => boolean) =>
      branches.length > 0 && branches.every(test);
    return [
      { key: 'DESCRIPTION', done: !!b.description },
      {
        key: 'HOURS',
        done: every((x) => Object.values(x.openingRules as WeeklyHours).some((d) => d.length > 0)),
      },
      { key: 'SERVICE', done: every((x) => x.services.length > 0) },
      { key: 'TEAM', done: every((x) => x.resources.some((r) => r.resourceServices.length > 0)) },
      {
        key: 'SCHEDULE',
        done: every((x) => x.resources.some((r) => r.resourceServices.length > 0 && r.shifts.length > 0)),
      },
      { key: 'IDENTITY', done: kinds.has('IDENTITY') },
      { key: 'BUSINESS_PROOF', done: kinds.has('BUSINESS_PROOF') },
      ...(b.category.requiresClinicalVerification
        ? [{ key: 'PROFESSIONAL_REGISTRATION' as const, done: kinds.has('PROFESSIONAL_REGISTRATION') }]
        : []),
    ];
  }

  async view(businessId: string): Promise<ProviderBusinessView> {
    const [b, checklist] = await Promise.all([
      this.db.business.findUniqueOrThrow({
        where: { id: businessId },
        include: {
          category: true,
          branchs: { orderBy: { createdAt: 'asc' } },
          businessPhotos: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
          verificationCases: {
            orderBy: { createdAt: 'desc' },
            include: { verificationEvidences: { orderBy: { createdAt: 'desc' } } },
          },
        },
      }),
      this.checklist(this.db, businessId),
    ]);
    const underReview = b.verificationCases.some((c) => c.status === 'PENDING');
    const reviewed = b.verificationCases
      .filter((c) => c.reviewedAt)
      .sort((x, y) => y.reviewedAt!.getTime() - x.reviewedAt!.getTime())[0];
    const newBranch = b.verificationStatus === 'VERIFIED' && b.branchs.some((x) => !x.active);
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      category: {
        slug: b.category.slug,
        name: b.category.name,
        nameHi: b.category.nameHi,
        icon: b.category.icon,
      },
      status: b.verificationStatus,
      reviewReason: underReview || reviewed?.status === 'VERIFIED' ? null : (reviewed?.reason ?? null),
      underReview,
      canSubmit:
        !underReview &&
        (SUBMITTABLE.includes(b.verificationStatus) || newBranch) &&
        checklist.every((c) => c.done),
      checklist,
      evidence: b.verificationCases.flatMap((c) =>
        c.verificationEvidences.map((e) => ({
          id: e.id,
          kind: e.kind as EvidenceKind,
          mimeType: e.mimeType,
          sizeBytes: e.sizeBytes,
          createdAt: e.createdAt.toISOString(),
        })),
      ),
      photos: b.businessPhotos.map((p) => ({ id: p.id, alt: p.alt })),
      branches: b.branchs.map((x) => ({ id: x.id, name: x.name, locality: x.locality, active: x.active })),
    };
  }

  async submit(userId: string, businessId: string, traceId: string) {
    await this.access.requireBusiness(userId, businessId, 'business.manage');
    await withTx(this.db, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${businessId}::uuid FOR UPDATE`;
      const b = await tx.business.findUniqueOrThrow({
        where: { id: businessId },
        include: { branchs: { select: { active: true } }, verificationCases: true },
      });
      if (b.verificationCases.some((c) => c.status === 'PENDING'))
        throw new AppError('INVALID_TRANSITION', 'This business is already under review');
      const newBranch = b.verificationStatus === 'VERIFIED' && b.branchs.some((x) => !x.active);
      if (!SUBMITTABLE.includes(b.verificationStatus) && !newBranch)
        throw new AppError('INVALID_TRANSITION', 'There is nothing to submit for review');
      const missing = (await this.checklist(tx, businessId)).filter((c) => !c.done).map((c) => c.key);
      if (missing.length)
        throw new AppError('VALIDATION_FAILED', 'Some steps are not finished', {
          fieldErrors: { checklist: missing },
        });
      const now = new Date();
      const draft = b.verificationCases.find((c) => c.status === 'DRAFT');
      const data = { status: 'PENDING' as const, submittedAt: now };
      const c = draft
        ? await tx.verificationCase.update({ where: { id: draft.id }, data })
        : await tx.verificationCase.create({ data: { businessId, ...data } });
      if (!newBranch)
        await tx.business.update({ where: { id: businessId }, data: { verificationStatus: 'PENDING' } });
      await audit(tx, {
        actorId: userId,
        action: 'business.submitted',
        targetType: 'verification_case',
        targetId: c.id,
        businessId,
        traceId,
      });
    });
    return this.view(businessId);
  }

  /** Unlocks the reviewed name and address. The business is not listed until it is reviewed again. */
  async reverify(userId: string, businessId: string, traceId: string) {
    await this.access.requireBusiness(userId, businessId, 'business.manage');
    await withTx(this.db, async (tx) => {
      const { count } = await tx.business.updateMany({
        where: { id: businessId, verificationStatus: 'VERIFIED' },
        data: { verificationStatus: 'REVERIFY' },
      });
      if (!count) throw new AppError('INVALID_TRANSITION', 'Only a verified business can be re-verified');
      await audit(tx, {
        actorId: userId,
        action: 'business.reverify_started',
        targetType: 'business',
        targetId: businessId,
        businessId,
        traceId,
      });
    });
    return this.view(businessId);
  }

  async addEvidence(
    userId: string,
    businessId: string,
    kind: EvidenceKind,
    file: UploadedFileData,
    traceId: string,
  ) {
    const { business } = await this.access.requireBusiness(userId, businessId, 'business.manage');
    if (business.verificationStatus === 'SUSPENDED')
      throw new AppError('INVALID_TRANSITION', 'This business is suspended. Please contact support.');
    const mimeType = sniffFile(file.buffer, ['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
    const storageKey = `evidence/${randomUUID()}`;
    await this.stored(storageKey, file.buffer, () =>
      withTx(this.db, async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${businessId}::uuid FOR UPDATE`;
        if (await tx.verificationCase.count({ where: { businessId, status: 'PENDING' } }))
          throw new AppError('INVALID_TRANSITION', 'Documents cannot change while the review is in progress');
        if ((await tx.verificationEvidence.count({ where: { case: { businessId } } })) >= 30)
          throw new AppError('CONFLICT', 'This business has too many documents. Please contact support.');
        const open =
          (await tx.verificationCase.findFirst({ where: { businessId, status: 'DRAFT' } })) ??
          (await tx.verificationCase.create({ data: { businessId, status: 'DRAFT' } }));
        const e = await tx.verificationEvidence.create({
          data: { caseId: open.id, storageKey, kind, mimeType, sizeBytes: file.size, uploadedById: userId },
        });
        await audit(tx, {
          actorId: userId,
          action: 'evidence.uploaded',
          targetType: 'verification_evidence',
          targetId: e.id,
          businessId,
          changes: { kind },
          traceId,
        });
      }),
    );
    return this.view(businessId);
  }

  /** Re-encodes to WebP: strips location and camera data, and anything hidden in the file. */
  async addPhoto(userId: string, businessId: string, alt: string, file: UploadedFileData) {
    await this.access.requireBusiness(userId, businessId, 'business.manage');
    sniffFile(file.buffer, ['image/jpeg', 'image/png', 'image/webp']);
    const body = await sharp(file.buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1200, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
      .catch(() => {
        throw new AppError('VALIDATION_FAILED', 'This image could not be read', {
          fieldErrors: { file: ['Try another image'] },
        });
      });
    const storageKey = `photos/${randomUUID()}`;
    await this.stored(storageKey, body, () =>
      withTx(this.db, async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM businesses WHERE id = ${businessId}::uuid FOR UPDATE`;
        const sortOrder = await tx.businessPhoto.count({ where: { businessId } });
        if (sortOrder >= 8) throw new AppError('CONFLICT', 'Use at most 8 photos. Remove one first.');
        await tx.businessPhoto.create({ data: { businessId, storageKey, alt, sortOrder } });
      }),
    );
    return this.view(businessId);
  }

  async removePhoto(userId: string, photoId: string) {
    const photo = await this.db.businessPhoto.findUnique({ where: { id: photoId } });
    if (!photo) throw notFound('Photo');
    await this.access.requireBusiness(userId, photo.businessId, 'business.manage');
    await this.db.businessPhoto.delete({ where: { id: photoId } });
    await this.storage.remove(photo.storageKey);
    return this.view(photo.businessId);
  }

  /** Writes the file first, and removes it again if the database refuses the record. */
  private async stored(key: string, body: Buffer, record: () => Promise<unknown>) {
    await this.storage.put(key, body);
    try {
      await record();
    } catch (e) {
      await this.storage.remove(key);
      if (isUnique(e)) throw new AppError('CONFLICT', 'Please try again');
      throw e;
    }
  }
}
