import { google } from 'googleapis';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { BadRequestError, ForbiddenError, NotFoundError, ServiceUnavailableError, UnauthorizedError } from '../../utils/errors.js';
import { extractGoogleSpreadsheetId } from './urlClassifier.js';

async function getAuthorizedGoogleClient(userId) {
  if (!env.isGoogleConfigured) {
    throw new ServiceUnavailableError(
      'Google Sheets API is not configured. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to backend/.env.',
      'GOOGLE_NOT_CONFIGURED'
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      googleAccessToken: true,
      googleRefreshToken: true,
      googleTokenExpiry: true,
    },
  });

  if (!user?.googleAccessToken && !user?.googleRefreshToken) {
    throw new BadRequestError(
      'Please connect your Google account to access private Google Sheets.',
      'GOOGLE_NOT_CONNECTED'
    );
  }

  const client = new google.auth.OAuth2(
    env.GOOGLE_CLIENT_ID,
    env.GOOGLE_CLIENT_SECRET,
    env.GOOGLE_REDIRECT_URI
  );
  client.setCredentials({
    access_token: user.googleAccessToken || undefined,
    refresh_token: user.googleRefreshToken || undefined,
    expiry_date: user.googleTokenExpiry ? user.googleTokenExpiry.getTime() : undefined,
  });

  return client;
}

function handleGoogleApiError(err) {
  const status = err?.code || err?.response?.status;
  const gMsg = String(err?.response?.data?.error?.message || err?.message || '');

  if (status === 401 || /invalid_grant|invalid credentials|token has been expired/i.test(gMsg)) {
    throw new UnauthorizedError(
      'Your Google connection expired. Please click "Connect Google" again.',
      'GOOGLE_TOKEN_EXPIRED'
    );
  }
  if (status === 403 || /permission/i.test(gMsg)) {
    throw new ForbiddenError(
      'You do not have access to this Google Sheet. Connect the Google account that owns or can view it.',
      'GOOGLE_SHEET_FORBIDDEN'
    );
  }
  if (status === 404) {
    throw new NotFoundError(
      'Google Sheet not found. Please check the link and try again.',
      'GOOGLE_SHEET_NOT_FOUND'
    );
  }
  if (status === 400 && /not supported for this document/i.test(gMsg)) {
    throw new BadRequestError(
      'This file is an Excel file stored on Google Drive, not a Google Sheet. Please download it and use the Excel / CSV tab instead.',
      'GOOGLE_UNSUPPORTED_DOC'
    );
  }
  throw err;
}

export const googleSheetsService = {
  parseSpreadsheetUrl(urlOrId) {
    const id = extractGoogleSpreadsheetId(urlOrId);
    if (!id) {
      throw new BadRequestError(
        'Invalid Google Sheets URL or Spreadsheet ID. Example: https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit',
        'INVALID_SPREADSHEET_URL'
      );
    }
    return id;
  },

  async fetchMetadata(userId, urlOrId) {
    const spreadsheetId = this.parseSpreadsheetUrl(urlOrId);
    const auth = await getAuthorizedGoogleClient(userId);
    const sheetsApi = google.sheets({ version: 'v4', auth });

    let response;
    try {
      response = await sheetsApi.spreadsheets.get({
        spreadsheetId,
        fields: 'properties.title,sheets.properties(sheetId,title,gridProperties)',
      });
    } catch (err) {
      handleGoogleApiError(err);
    }

    const title = response.data.properties?.title || 'Untitled Spreadsheet';
    const sheets = (response.data.sheets || []).map((s) => ({
      sheetId: s.properties?.sheetId,
      name: s.properties?.title,
      rowCount: s.properties?.gridProperties?.rowCount || 0,
      columnCount: s.properties?.gridProperties?.columnCount || 0,
    }));

    return { spreadsheetId, title, sheets };
  },

  async fetchSheetValues(userId, spreadsheetId, worksheetName) {
    const auth = await getAuthorizedGoogleClient(userId);
    const sheetsApi = google.sheets({ version: 'v4', auth });

    const escapedName = `'${String(worksheetName).replace(/'/g, "''")}'`;
    let response;
    try {
      response = await sheetsApi.spreadsheets.values.get({
        spreadsheetId,
        range: escapedName,
        valueRenderOption: 'FORMATTED_VALUE',
      });
    } catch (err) {
      handleGoogleApiError(err);
    }

    const values = response.data.values || [];
    if (values.length === 0) {
      return { headers: [], rows: [] };
    }

    const maxCols = values.reduce((max, r) => Math.max(max, r.length), 0);
    const headers = Array.from({ length: maxCols }, (_, i) => String(values[0][i] || `Column ${i + 1}`).trim());
    const rows = values.slice(1).map((r) => Array.from({ length: maxCols }, (_, i) => r[i] ?? ''));

    return { headers, rows };
  },

  async downloadDriveFile(userId, fileId) {
    const auth = await getAuthorizedGoogleClient(userId);
    const drive = google.drive({ version: 'v3', auth });
    const meta = await drive.files.get({ fileId, fields: 'id,name,mimeType,size' });
    const stream = await drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
    return {
      buffer: Buffer.from(stream.data),
      fileName: meta.data.name || 'drive-file',
      mimeType: meta.data.mimeType || 'application/octet-stream',
    };
  },
};
