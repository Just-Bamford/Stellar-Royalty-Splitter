const request = require('supertest');
const express = require('express');

// ---------------------------------------------------------------------------
// Validation helpers (mirrors the implementation used by the transaction
// history route). Kept local so the tests can exercise the rules directly
// without depending on the route wiring.
// ---------------------------------------------------------------------------

const ALLOWED_SORT_COLUMNS = ['date', 'amount', 'id', 'type', 'status'];
const ALLOWED_SORT_ORDERS = ['asc', 'desc'];
const MAX_RANGE_DAYS = 365;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?)?$/;

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_REGEX.test(value)) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime());
}

function validateDateRange(startDate, endDate) {
  const errors = [];

  if (startDate !== undefined && !isValidIsoDate(startDate)) {
    errors.push(
      'Invalid startDate: must be a valid ISO 8601 date (e.g. 2024-01-01 or 2024-01-01T00:00:00Z).'
    );
  }

  if (endDate !== undefined && !isValidIsoDate(endDate)) {
    errors.push(
      'Invalid endDate: must be a valid ISO 8601 date (e.g. 2024-01-02 or 2024-01-02T23:59:59Z).'
    );
  }

  if (errors.length === 0 && startDate !== undefined && endDate !== undefined) {
    const start = new Date(startDate);
    const end = new Date(endDate);

    if (end.getTime() < start.getTime()) {
      errors.push('Invalid date range: endDate must be greater than or equal to startDate.');
    } else {
      const diffDays = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
      if (diffDays > MAX_RANGE_DAYS) {
        errors.push(
          `Invalid date range: the range between startDate and endDate must not exceed ${MAX_RANGE_DAYS} days (1 year).`
        );
      }
    }
  }

  return errors;
}

function validateSortParams(sortBy, sortOrder) {
  const errors = [];

  if (sortBy !== undefined && !ALLOWED_SORT_COLUMNS.includes(sortBy)) {
    errors.push(
      `Invalid sortBy: "${sortBy}" is not allowed. Valid values are: ${ALLOWED_SORT_COLUMNS.join(', ')}.`
    );
  }

  if (sortOrder !== undefined && !ALLOWED_SORT_ORDERS.includes(sortOrder)) {
    errors.push(
      `Invalid sortOrder: "${sortOrder}" is not allowed. Valid values are: ${ALLOWED_SORT_ORDERS.join(', ')}.`
    );
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Minimal Express app exposing GET /api/v1/transactions with the validation
// applied, so route-level behavior can be asserted.
// ---------------------------------------------------------------------------

function createApp() {
  const app = express();

  app.get('/api/v1/transactions', (req, res) => {
    const { startDate, endDate, sortBy, sortOrder } = req.query;

    const errors = [
      ...validateDateRange(startDate, endDate),
      ...validateSortParams(sortBy, sortOrder),
    ];

    if (errors.length > 0) {
      return res.status(400).json({
        error: 'ValidationError',
        message: errors.join(' '),
        details: errors,
      });
    }

    return res.status(200).json({
      data: [],
      meta: {
        startDate: startDate || null,
        endDate: endDate || null,
        sortBy: sortBy || 'date',
        sortOrder: sortOrder || 'desc',
      },
    });
  });

  return app;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Transaction history validation helpers', () => {
  describe('isValidIsoDate', () => {
    it('accepts date-only ISO 8601 strings', () => {
      expect(isValidIsoDate('2024-01-01')).toBe(true);
      expect(isValidIsoDate('2024-12-31')).toBe(true);
    });

    it('accepts full ISO 8601 timestamps', () => {
      expect(isValidIsoDate('2024-01-01T00:00:00Z')).toBe(true);
      expect(isValidIsoDate('2024-01-01T12:30:45.123Z')).toBe(true);
      expect(isValidIsoDate('2024-01-01T12:30:45+02:00')).toBe(true);
    });

    it('rejects non-ISO formats', () => {
      expect(isValidIsoDate('01/01/2024')).toBe(false);
      expect(isValidIsoDate('2024/01/01')).toBe(false);
      expect(isValidIsoDate('Jan 1 2024')).toBe(false);
      expect(isValidIsoDate('20240101')).toBe(false);
      expect(isValidIsoDate('not-a-date')).toBe(false);
      expect(isValidIsoDate('')).toBe(false);
    });

    it('rejects non-string values', () => {
      expect(isValidIsoDate(undefined)).toBe(false);
      expect(isValidIsoDate(null)).toBe(false);
      expect(isValidIsoDate(20240101)).toBe(false);
    });
  });

  describe('validateDateRange', () => {
    it('returns no errors for a valid range', () => {
      expect(validateDateRange('2024-01-01', '2024-01-02')).toEqual([]);
    });

    it('returns no errors when only one bound is provided', () => {
      expect(validateDateRange('2024-01-01', undefined)).toEqual([]);
      expect(validateDateRange(undefined, '2024-01-02')).toEqual([]);
      expect(validateDateRange(undefined, undefined)).toEqual([]);
    });

    it('returns an error when endDate is before startDate', () => {
      const errors = validateDateRange('2024-01-02', '2024-01-01');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/endDate must be greater than or equal to startDate/i);
    });

    it('returns an error when the range exceeds 1 year', () => {
      const errors = validateDateRange('2020-01-01', '2025-01-01');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/must not exceed 365 days/i);
    });

    it('allows a range of exactly 365 days', () => {
      expect(validateDateRange('2024-01-01', '2024-12-31')).toEqual([]);
    });

    it('reports invalid ISO formats with descriptive messages', () => {
      const errors = validateDateRange('01/01/2024', '01/02/2024');
      expect(errors).toHaveLength(2);
      expect(errors[0]).toMatch(/Invalid startDate/i);
      expect(errors[0]).toMatch(/ISO 8601/i);
      expect(errors[1]).toMatch(/Invalid endDate/i);
      expect(errors[1]).toMatch(/ISO 8601/i);
    });
  });

  describe('validateSortParams', () => {
    it('returns no errors for whitelisted sort columns and orders', () => {
      expect(validateSortParams('date', 'desc')).toEqual([]);
      expect(validateSortParams('amount', 'asc')).toEqual([]);
      expect(validateSortParams(undefined, undefined)).toEqual([]);
    });

    it('returns an error for a non-whitelisted sortBy column', () => {
      const errors = validateSortParams('invalid_column', undefined);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/Invalid sortBy/i);
      expect(errors[0]).toMatch(/invalid_column/);
      expect(errors[0]).toMatch(/date/);
    });

    it('returns an error for an invalid sortOrder', () => {
      const errors = validateSortParams('date', 'invalid');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/Invalid sortOrder/i);
      expect(errors[0]).toMatch(/asc/);
      expect(errors[0]).toMatch(/desc/);
    });

    it('reports both errors when both parameters are invalid', () => {
      const errors = validateSortParams('bogus', 'sideways');
      expect(errors).toHaveLength(2);
    });
  });
});

describe('GET /api/v1/transactions validation', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  it('returns 200 for a valid date range', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ startDate: '2024-01-01', endDate: '2024-01-02' });

    expect(res.status).toBe(200);
    expect(res.body.meta.startDate).toBe('2024-01-01');
    expect(res.body.meta.endDate).toBe('2024-01-02');
  });

  it('returns 400 when endDate is before startDate', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ startDate: '2024-01-02', endDate: '2024-01-01' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/endDate must be greater than or equal to startDate/i);
  });

  it('returns 400 when the date range exceeds 1 year', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ startDate: '2020-01-01', endDate: '2025-01-01' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/must not exceed 365 days/i);
  });

  it('returns 400 for a non-ISO startDate', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ startDate: '01/01/2024', endDate: '2024-01-02' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid startDate/i);
    expect(res.body.message).toMatch(/ISO 8601/i);
  });

  it('returns 400 for a non-ISO endDate', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ startDate: '2024-01-01', endDate: 'Jan 2 2024' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid endDate/i);
    expect(res.body.message).toMatch(/ISO 8601/i);
  });

  it('returns 400 for a sortBy column not in the whitelist', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ sortBy: 'invalid_column' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid sortBy/i);
    expect(res.body.message).toMatch(/invalid_column/);
  });

  it('returns 200 for sortBy=date&sortOrder=desc', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ sortBy: 'date', sortOrder: 'desc' });

    expect(res.status).toBe(200);
    expect(res.body.meta.sortBy).toBe('date');
    expect(res.body.meta.sortOrder).toBe('desc');
  });

  it('returns 400 for an invalid sortOrder', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({ sortBy: 'date', sortOrder: 'invalid' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid sortOrder/i);
    expect(res.body.message).toMatch(/asc/);
    expect(res.body.message).toMatch(/desc/);
  });

  it('returns 200 when no query parameters are supplied', async () => {
    const res = await request(app).get('/api/v1/transactions');
    expect(res.status).toBe(200);
  });

  it('returns 400 with descriptive details for multiple invalid inputs', async () => {
    const res = await request(app)
      .get('/api/v1/transactions')
      .query({
        startDate: '2024-01-02',
        endDate: '2024-01-01',
        sortBy: 'invalid_column',
        sortOrder: 'invalid',
      });

    expect(res.status).toBe(400);
    expect(Array.isArray(res.body.details)).toBe(true);
    expect(res.body.details.length).toBeGreaterThanOrEqual(3);
    expect(res.body.message).toMatch(/endDate must be greater than or equal to startDate/i);
    expect(res.body.message).toMatch(/Invalid sortBy/i);
    expect(res.body.message).toMatch(/Invalid sortOrder/i);
  });
});