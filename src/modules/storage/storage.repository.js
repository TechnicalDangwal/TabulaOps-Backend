import { prisma } from '../../config/prisma.js';
import { buildOrderBy } from '../../utils/pagination.js';

export const storageRepository = {
  async create(data, tx = prisma) {
    return tx.fileAsset.create({ data });
  },

  async findById(id) {
    return prisma.fileAsset.findUnique({
      where: { id },
      include: {
        uploadedBy: { select: { id: true, fullName: true, email: true } },
        dataset: { select: { id: true, name: true, ownerId: true, isPrivate: true } },
        record: { select: { id: true, sourceRowNumber: true } },
        _count: { select: { documents: true } },
      },
    });
  },

  async findByIdempotencyKey(idempotencyKey) {
    if (!idempotencyKey) return null;
    return prisma.fileAsset.findUnique({ where: { idempotencyKey } });
  },

  async findByChecksum(checksum) {
    if (!checksum) return null;
    return prisma.fileAsset.findFirst({
      where: {
        checksum,
        processingStatus: 'UPLOADED',
        deletedAt: null,
      },
    });
  },

  async update(id, data, tx = prisma) {
    return tx.fileAsset.update({ where: { id }, data });
  },

  async findMany({ where, skip, take, sortBy, sortOrder }) {
    const orderBy = buildOrderBy(
      sortBy,
      sortOrder,
      ['originalFileName', 'fileSize', 'createdAt', 'processingStatus', 'mimeType'],
      { createdAt: 'desc' }
    );
    const [items, total] = await Promise.all([
      prisma.fileAsset.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          uploadedBy: { select: { id: true, fullName: true, email: true } },
          dataset: { select: { id: true, name: true } },
          _count: { select: { documents: true } },
        },
      }),
      prisma.fileAsset.count({ where }),
    ]);
    return { items, total };
  },

  async countRecordReferences(assetId) {
    // Checks JSONB records referencing this assetId
    const rows = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS count
      FROM dataset_records
      WHERE deleted_at IS NULL
        AND data::text LIKE ${'%' + assetId + '%'}
    `;
    return rows?.[0]?.count || 0;
  },
};
