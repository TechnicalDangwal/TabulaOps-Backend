import { suggest, formatNext } from '../datasets/sequence.js';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AUDIT_MODULES } from '../../constants/permissions.js';
import { computeRowHash, sha256 } from '../../utils/crypto.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { safeColumnKey } from '../../utils/pagination.js';
import { jobQueue } from '../../jobs/queue.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { storageService } from '../storage/storage.service.js';
import { parseCsvBuffer, parseExcelSheet } from './spreadsheetParser.js';
import { googleSheetsService } from './googleSheets.service.js';
import {
  analyzeSpreadsheetData,
  classifyUrl,
  coerceCellValue,
  URL_CATEGORIES,
} from './urlClassifier.js';

function analyzeImport(headers,rows) {
  const analysis = analyzeSpreadsheetData(headers,rows);
  for (const column of analysis.columns) {
    if (!['text','number'].includes(column.detectedType)) continue;
    const proposal = suggest(rows.map(row => row[column.index]));
    if (proposal) column.nextReference = formatNext(proposal);
  }
  return analysis;
}

export const MIGRATION_QUEUE_NAME = 'data-migrations';

// Transient staging cache for uploaded buffers awaiting confirmation (TTL 30m)
// For multi-node production deployments, back with Redis/Cloudinary temp storage.
const stagingStore = new Map();

function saveStagedPayload(migrationId, payload) {
  stagingStore.set(migrationId, {
    ...payload,
    expiresAt: Date.now() + 30 * 60 * 1000,
  });
}

function getStagedPayload(migrationId) {
  const entry = stagingStore.get(migrationId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    stagingStore.delete(migrationId);
    return null;
  }
  return entry;
}

async function runWithConcurrency(items, limit, workerFn) {
  const results = [];
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await workerFn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, () => next());
  await Promise.all(workers);
  return results;
}

export const migrationService = {
  async log(migrationId, { level = 'INFO', stage, rowNumber = null, columnName = null, sourceUrl = null, message, metadata = undefined }) {
    await prisma.migrationLog.create({
      data: { migrationId, level, stage, rowNumber, columnName, sourceUrl, message, metadata },
    });
  },

  async createFilePreview({ buffer, originalName, worksheetName, userId, sourceType }) {
    const parsed =
      sourceType === 'CSV'
        ? parseCsvBuffer(buffer)
        : await parseExcelSheet(buffer, worksheetName || null);

    const analysis = analyzeImport(parsed.headers, parsed.rows);
    const idempotencyKey = sha256(`${userId}:${originalName}:${parsed.worksheetName}:${parsed.rows.length}:${buffer.length}`);

    const existing = await prisma.migration.findUnique({ where: { idempotencyKey } });
    const migration =
      existing && existing.status === 'PREVIEW_READY'
        ? await prisma.migration.update({
            where: { id: existing.id },
            data: {
              columnAnalysis: analysis.columns,
              summary: analysis.summary,
              previewData: {
                headers: parsed.headers,
                sampleRows: parsed.rows.slice(0, 25),
                sheets: parsed.sheets,
              },
              totalRows: parsed.rows.length,
            },
          })
        : await prisma.migration.create({
            data: {
              sourceType,
              sourceName: originalName,
              worksheetName: parsed.worksheetName,
              status: 'PREVIEW_READY',
              idempotencyKey: existing ? `${idempotencyKey}-${Date.now()}` : idempotencyKey,
              columnAnalysis: analysis.columns,
              summary: analysis.summary,
              previewData: {
                headers: parsed.headers,
                sampleRows: parsed.rows.slice(0, 25),
                sheets: parsed.sheets,
              },
              totalRows: parsed.rows.length,
              filesDetected: analysis.summary.filesRequiringUpload,
              createdById: userId,
            },
          });

    saveStagedPayload(migration.id, { headers: parsed.headers, rows: parsed.rows, rowNumbers: parsed.rowNumbers });
    await this.log(migration.id, {
      stage: 'ANALYZE',
      message: `Analyzed ${parsed.rows.length} row(s) and ${parsed.headers.length} column(s) from "${parsed.worksheetName}".`,
      metadata: analysis.summary,
    });

    return {
      migration,
      sheets: parsed.sheets,
      headers: parsed.headers,
      previewRows: parsed.rows.slice(0, 25),
      columnAnalysis: analysis.columns,
      summary: analysis.summary,
    };
  },

  async createGoogleSheetsPreview({ spreadsheetUrl, worksheetName, userId }) {
    const meta = await googleSheetsService.fetchMetadata(userId, spreadsheetUrl);
    const selectedTab = worksheetName || meta.sheets[0]?.name;
    if (!selectedTab) {
      throw new BadRequestError('No worksheets found in this Google Spreadsheet.');
    }

    const { headers, rows, rowNumbers } = await googleSheetsService.fetchSheetValues(userId, meta.spreadsheetId, selectedTab);
    const analysis = analyzeImport(headers, rows);

    const migration = await prisma.migration.create({
      data: {
        sourceType: 'GOOGLE_SHEETS',
        sourceName: meta.title,
        sourceUrl: spreadsheetUrl,
        sourceSpreadsheetId: meta.spreadsheetId,
        worksheetName: selectedTab,
        status: 'PREVIEW_READY',
        columnAnalysis: analysis.columns,
        summary: analysis.summary,
        previewData: {
          headers,
          sampleRows: rows.slice(0, 25),
          sheets: meta.sheets,
        },
        totalRows: rows.length,
        filesDetected: analysis.summary.filesRequiringUpload,
        createdById: userId,
      },
    });

    saveStagedPayload(migration.id, { headers, rows, rowNumbers });
    return {
      migration,
      sheets: meta.sheets,
      headers,
      previewRows: rows.slice(0, 25),
      columnAnalysis: analysis.columns,
      summary: analysis.summary,
    };
  },

  async startMigration(migrationId, { datasetName, description, columnMappings, uploadFiles = true, deduplicate = true, isPrivate = true }, userId, req) {
    const migration = await prisma.migration.findUnique({ where: { id: migrationId } });
    if (!migration || migration.createdById !== userId) throw new NotFoundError('Migration job not found');
    if (!['PREVIEW_READY', 'FAILED'].includes(migration.status)) {
      throw new ConflictError(`Migration cannot be started from status "${migration.status}"`);
    }

    const staged = getStagedPayload(migrationId);
    if (!staged && migration.sourceType !== 'GOOGLE_SHEETS') {
      throw new BadRequestError('Staged spreadsheet data expired. Please re-upload the file to preview again.', 'STAGING_EXPIRED');
    }

    await prisma.migration.update({
      where: { id: migrationId },
      data: {
        status: 'QUEUED',
        cancelRequested: false,
        columnMappings: columnMappings || undefined,
        errorMessage: null,
      },
    });

    const job = await jobQueue.enqueue(MIGRATION_QUEUE_NAME, 'execute-migration', {
      migrationId,
      datasetName: datasetName || `${migration.sourceName}${migration.worksheetName ? ` — ${migration.worksheetName}` : ''}`,
      description: description || `Imported from ${migration.sourceType} (${migration.sourceName})`,
      columnMappings,
      uploadFiles,
      deduplicate,
      isPrivate,
      userId,
    }, { jobId: `mig-${migrationId}` });

    await prisma.migration.update({
      where: { id: migrationId },
      data: { jobId: String(job.id) },
    });

    await activityLogService.logFromRequest(req, {
      action: 'MIGRATION_STARTED',
      module: AUDIT_MODULES.MIGRATION,
      resourceType: 'Migration',
      resourceId: migrationId,
      metadata: { sourceType: migration.sourceType, totalRows: migration.totalRows, queueMode: job.mode },
    });

    return { migrationId, jobId: job.id, status: 'QUEUED', queueMode: job.mode };
  },

  async executeMigrationJob({ migrationId, datasetName, description, columnMappings, uploadFiles, deduplicate, isPrivate, userId }) {
    const startedAt = Date.now();
    const migration = await prisma.migration.findUnique({ where: { id: migrationId } });
    if (!migration) return;

    await prisma.migration.update({
      where: { id: migrationId },
      data: { status: 'PROCESSING', startedAt: new Date() },
    });

    try {
      let staged = getStagedPayload(migrationId);
      if (!staged && migration.sourceType === 'GOOGLE_SHEETS') {
        const fetched = await googleSheetsService.fetchSheetValues(
          userId,
          migration.sourceSpreadsheetId,
          migration.worksheetName
        );
        staged = fetched;
      }
      if (!staged) {
        throw new Error('Staged spreadsheet data is no longer available.');
      }

      const { headers, rows } = staged;
      const usedKeys = new Set();
      const mappingByIndex = new Map();
      if (Array.isArray(columnMappings)) {
        for (const m of columnMappings) {
          mappingByIndex.set(m.index, m);
        }
      }

      const analysisCols = Array.isArray(migration.columnAnalysis) ? migration.columnAnalysis : [];
      const columnsMeta = headers.map((header, idx) => {
        const userMap = mappingByIndex.get(idx);
        const analyzed = analysisCols[idx];
        const displayName = userMap?.displayName || String(header || `Column ${idx + 1}`);
        const dataType = userMap?.dataType || analyzed?.detectedType || 'text';
        const include = userMap?.include !== false;
        const key = safeColumnKey(header, usedKeys, idx);
        let sequence;
        if (include && userMap?.automatic) {
          sequence = suggest(rows.map(row => row[idx]));
          if (!sequence || formatNext(sequence) !== analyzed?.nextReference || !['text','number'].includes(dataType)) {
            throw new ConflictError('Numbering changed. Review the spreadsheet again.');
          }
        }
        return {
          index: idx,
          sequence,
          key,
          originalName: String(header || `Column ${idx + 1}`),
          displayName,
          detectedType: analyzed?.detectedType || 'text',
          dataType,
          include,
        };
      }).filter((c) => c.include);

      // Create target dataset + columns transactionally
      const dataset = await prisma.$transaction(
        async (tx) => {
          const created = await tx.dataset.create({
            data: {
              name: datasetName,
              description,
              sourceType: migration.sourceType,
              sourceName: migration.sourceName,
              sourceSpreadsheetId: migration.sourceSpreadsheetId,
              sourceWorksheetName: migration.worksheetName,
              sourceUrl: migration.sourceUrl,
              isPrivate,
              ownerId: userId,
              columnCount: columnsMeta.length,
              metadata: { migrationId },
            },
          });

          await tx.datasetColumn.createMany({
            data: columnsMeta.map((c, orderIdx) => ({
              datasetId: created.id,
              key: c.key,
              originalName: c.originalName,
              displayName: c.displayName,
              orderIndex: orderIdx,
              stats: c.sequence ? {sequence:c.sequence} : undefined,
              detectedType: c.detectedType,
              dataType: c.dataType,
            })),
          });

          await tx.migration.update({where:{id:migrationId},data:{datasetId:created.id}});
          return created;
        },
        { maxWait: 15000, timeout: 60000 }
      );

      await prisma.migration.update({
        where: { id: migrationId },
        data: { datasetId: dataset.id, totalRows: rows.length },
      });

      let processedRows = 0;
      let importedRows = 0;
      let skippedRows = 0;
      let failedRows = 0;
      let filesUploaded = 0;
      let filesFailed = 0;
      const seenHashes = new Set();
      const fileTasks = [];
      const batchSize = env.MIGRATION_BATCH_SIZE;

      for (let start = 0; start < rows.length; start += batchSize) {
        // Check cooperative cancellation
        const check = await prisma.migration.findUnique({
          where: { id: migrationId },
          select: { cancelRequested: true },
        });
        if (check?.cancelRequested) {
          await prisma.migration.update({
            where: { id: migrationId },
            data: { status: 'CANCELLED', completedAt: new Date(), durationMs: Date.now() - startedAt },
          });
          await this.log(migrationId, { level: 'WARN', stage: 'CANCEL', message: 'Migration cancelled by user.' });
          return;
        }

        const chunk = rows.slice(start, start + batchSize);
        const batchInserts = [];

        for (let i = 0; i < chunk.length; i++) {
          const rowNumber = staged.rowNumbers?.[start + i] ?? start + i + 2;
          const rawRow = chunk[i];
          processedRows += 1;

          try {
            const dataObj = {};
            const rawObj = {};
            for (const col of columnsMeta) {
              const rawVal = rawRow[col.index];
              rawObj[col.key] = rawVal ?? null;
              dataObj[col.key] = coerceCellValue(rawVal, col.dataType);
            }

            const rowHash = computeRowHash(dataObj);
            if (deduplicate && seenHashes.has(rowHash)) {
              skippedRows += 1;
              continue;
            }
            seenHashes.add(rowHash);

            batchInserts.push({
              datasetId: dataset.id,
              sourceRowNumber: rowNumber,
              data: dataObj,
              rawData: rawObj,
              rowHash,
              version: 1,
              createdById: userId,
              updatedById: userId,
            });
          } catch (rowErr) {
            failedRows += 1;
            await this.log(migrationId, {
              level: 'ERROR',
              stage: 'ROW_PARSE',
              rowNumber,
              message: rowErr.message || 'Failed to parse row',
            });
          }
        }

        if (batchInserts.length > 0) {
          // Single batched INSERT ... RETURNING round-trip (avoids P2028 transaction timeouts on Neon)
          const inserted = await prisma.datasetRecord.createManyAndReturn({
            data: batchInserts,
          });
          importedRows += inserted.length;

          // Collect eligible file URLs for controlled Cloudinary upload
          if (uploadFiles) {
            const reviewLogs = [];
            for (const rec of inserted) {
              for (const col of columnsMeta) {
                const cellVal = rec.data?.[col.key];
                if (typeof cellVal !== 'string' || !/^https?:\/\//i.test(cellVal)) continue;
                const urlInfo = classifyUrl(cellVal);
                if (urlInfo?.shouldUploadToCloudinary) {
                  fileTasks.push({
                    recordId: rec.id,
                    rowNumber: rec.sourceRowNumber,
                    columnKey: col.key,
                    sourceUrl: cellVal,
                    isGoogleDrive: false,
                  });
                } else if (urlInfo?.category === URL_CATEGORIES.GOOGLE_DRIVE && urlInfo.googleId) {
                  fileTasks.push({
                    recordId: rec.id,
                    rowNumber: rec.sourceRowNumber,
                    columnKey: col.key,
                    sourceUrl: cellVal,
                    isGoogleDrive: true,
                    googleFileId: urlInfo.googleId,
                  });
                } else if (urlInfo?.requiresReview) {
                  reviewLogs.push({
                    migrationId,
                    level: 'WARN',
                    stage: 'URL_REVIEW',
                    rowNumber: rec.sourceRowNumber,
                    columnName: col.originalName,
                    sourceUrl: cellVal,
                    message: urlInfo.reason,
                  });
                }
              }
            }
            if (reviewLogs.length > 0) {
              await prisma.migrationLog.createMany({ data: reviewLogs });
            }
          }
        }

        await prisma.migration.update({
          where: { id: migrationId },
          data: { processedRows, importedRows, skippedRows, failedRows },
        });
      }

      // Process Cloudinary uploads with bounded concurrency (both direct URLs & Google Drive files)
      if (fileTasks.length > 0) {
        await runWithConcurrency(fileTasks, env.MIGRATION_FILE_CONCURRENCY, async (task) => {
          let result;
          if (task.isGoogleDrive) {
            try {
              const driveFile = await googleSheetsService.downloadDriveFile(userId, task.googleFileId);
              if (driveFile.buffer.length > env.maxDownloadSizeBytes) {
                throw new Error(`Google Drive file exceeds ${env.MAX_DOWNLOAD_SIZE_MB} MB limit`);
              }
              const uploaded = await storageService.uploadBufferAsset({
                buffer: driveFile.buffer,
                originalFileName: driveFile.fileName,
                declaredMimeType: driveFile.mimeType,
                uploadedById: userId,
                datasetId: dataset.id,
                recordId: task.recordId,
                columnName: task.columnKey,
                originalSourceUrl: task.sourceUrl,
                folder: `${env.CLOUDINARY_UPLOAD_FOLDER}/migrations`,
                idempotencyKey: sha256(`${dataset.id}:${task.sourceUrl}`),
              });
              result = { asset: uploaded.asset, status: uploaded.deduplicated ? 'deduplicated' : 'uploaded' };
            } catch (driveErr) {
              const failedAsset = await prisma.fileAsset.create({
                data: {
                  originalFileName: `drive-${task.googleFileId}`,
                  originalSourceUrl: task.sourceUrl,
                  storageProvider: 'cloudinary',
                  accessMode: 'authenticated',
                  datasetId: dataset.id,
                  recordId: task.recordId,
                  columnName: task.columnKey,
                  uploadedById: userId,
                  processingStatus: 'FAILED',
                  errorMessage: driveErr.message || 'Failed to download/upload Google Drive file',
                },
              }).catch(() => null);
              result = { asset: failedAsset, status: 'failed', error: driveErr.message };
            }
          } else {
            result = await storageService.ingestFromExternalUrl({
              sourceUrl: task.sourceUrl,
              uploadedById: userId,
              datasetId: dataset.id,
              recordId: task.recordId,
              columnName: task.columnKey,
            });
          }

          if (result.status === 'uploaded' || result.status === 'deduplicated') {
            filesUploaded += 1;
            const currentRec = await prisma.datasetRecord.findUnique({ where: { id: task.recordId } });
            if (currentRec) {
              const updatedData = {
                ...(currentRec.data || {}),
                [task.columnKey]: {
                  type: 'file',
                  assetId: result.asset.id,
                  fileName: result.asset.originalFileName,
                  resourceType: result.asset.resourceType,
                  mimeType: result.asset.mimeType,
                  originalSourceUrl: task.sourceUrl,
                },
              };
              await prisma.datasetRecord.update({
                where: { id: task.recordId },
                data: { data: updatedData },
              });
            }
            await this.log(migrationId, {
              stage: 'FILE_UPLOAD',
              rowNumber: task.rowNumber,
              columnName: task.columnKey,
              sourceUrl: task.sourceUrl,
              message: `Uploaded to ${result.asset.storageProvider} (${result.status}).`,
              metadata: { assetId: result.asset.id },
            });
          } else {
            filesFailed += 1;
            await this.log(migrationId, {
              level: 'ERROR',
              stage: 'FILE_UPLOAD',
              rowNumber: task.rowNumber,
              columnName: task.columnKey,
              sourceUrl: task.sourceUrl,
              message: `File upload failed (original URL preserved): ${result.error || 'Unknown error'}`,
              metadata: { assetId: result.asset?.id },
            });
          }
        });
      }

      await prisma.dataset.update({
        where: { id: dataset.id },
        data: { rowCount: importedRows },
      });

      const finalStatus =
        failedRows > 0 || filesFailed > 0 ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED';
      const durationMs = Date.now() - startedAt;

      await prisma.migration.update({
        where: { id: migrationId },
        data: {
          status: finalStatus,
          processedRows,
          importedRows,
          skippedRows,
          failedRows,
          filesDetected: fileTasks.length,
          filesUploaded,
          filesFailed,
          completedAt: new Date(),
          durationMs,
        },
      });

      stagingStore.delete(migrationId);

      await this.log(migrationId, {
        stage: 'COMPLETE',
        message: `Migration finished: ${importedRows} imported, ${skippedRows} skipped, ${filesUploaded} files uploaded, ${filesFailed} failed.`,
        metadata: { durationMs, datasetId: dataset.id },
      });
    } catch (err) {
      logger.error({ err, migrationId }, 'Migration job failed');
      await prisma.migration.update({
        where: { id: migrationId },
        data: {
          status: 'FAILED',
          errorMessage: err.message || 'Migration failed unexpectedly',
          completedAt: new Date(),
          durationMs: Date.now() - startedAt,
        },
      });
      await this.log(migrationId, {
        level: 'ERROR',
        stage: 'FAILED',
        message: err.message || 'Migration failed unexpectedly',
      });
    }
  },
};

export async function registerMigrationProcessor() {
  await jobQueue.registerProcessor(
    MIGRATION_QUEUE_NAME,
    (payload) => migrationService.executeMigrationJob(payload),
    { concurrency: 2 }
  );
}
