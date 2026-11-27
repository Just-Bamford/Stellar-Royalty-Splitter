/**
 * Tests for Contract Versioning and Migration System
 * Issue #963
 */

const request = require('supertest');
const express = require('express');
const versioningRoutes = require('../src/routes/contract-versioning');
const versioningService = require('../src/services/contract-versioning');

const app = express();
app.use(express.json());
app.use('/api/v1/versioning', versioningRoutes);

const VALID_WASM_HASH_1 = 'a'.repeat(64);
const VALID_WASM_HASH_2 = 'B1c2D3e4'.repeat(8);
const VALID_WASM_HASH_3 = '0123456789abcdef'.repeat(4);

describe('Contract Versioning System', () => {
  let testContractId;
  let testVersion1;
  let testVersion2;
  let testMigrationId;

  beforeAll(() => {
    testContractId = 'CTEST123CONTRACT';
  });

  describe('Shadow Deployment', () => {
    it('should deploy a new version in shadow mode', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash: VALID_WASM_HASH_1,
          deployedBy: 'GDEPLOYER',
          metadata: { description: 'Test version 1' },
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.version).toHaveProperty('versionId');
      expect(response.body.version.state).toBe('shadow');

      testVersion1 = response.body.version.versionId;
    });

    it('should reject deployment without required fields', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    it.each([
      ['too short', 'abc123hash'],
      ['63 characters', 'a'.repeat(63)],
      ['65 characters', 'a'.repeat(65)],
      ['non-hex characters', 'g'.repeat(64)],
      ['embedded whitespace', `${'a'.repeat(32)} ${'a'.repeat(31)}`],
      ['0x prefix', `0x${'a'.repeat(62)}`],
    ])('should reject a malformed wasmHash (%s)', async (_label, wasmHash) => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash,
          deployedBy: 'GDEPLOYER',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
      expect(response.body.message).toBe('wasmHash must be a 64-character hex string');
    });

    it('should reject a non-string wasmHash even if it stringifies to a valid hash', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash: [VALID_WASM_HASH_1],
          deployedBy: 'GDEPLOYER',
        });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('wasmHash must be a 64-character hex string');
    });

    it('should reject an invalid contractId', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: 'bad id!',
          wasmHash: VALID_WASM_HASH_1,
          deployedBy: 'GDEPLOYER',
        });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('contractId must be a valid contract identifier');
    });

    it('should reject an invalid deployedBy', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash: VALID_WASM_HASH_1,
          deployedBy: '<script>',
        });

      expect(response.status).toBe(400);
      expect(response.body.message).toBe('deployedBy must be a valid identifier');
    });

    it('should deploy a second version', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash: VALID_WASM_HASH_2,
          deployedBy: 'GDEPLOYER',
          metadata: { description: 'Test version 2' },
        });

      expect(response.status).toBe(201);
      testVersion2 = response.body.version.versionId;
    });
  });

  describe('Migration Start', () => {
    it('should start migration with canary rollout', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion1,
          toVersion: testVersion2,
          initialPercentage: 5,
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.migration.rolloutPercentage).toBe(5);
      expect(response.body.migration.status).toBe('in_progress');

      testMigrationId = response.body.migration.migrationId;
    });

    it('should reject invalid percentage', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion1,
          toVersion: testVersion2,
          initialPercentage: 150,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    it('should reject invalid fromVersion identifier', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: 'invalid version identifier with spaces',
          toVersion: testVersion2,
          initialPercentage: 5,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    it('should reject invalid toVersion identifier', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion1,
          toVersion: 'invalid; DROP TABLE;',
          initialPercentage: 5,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    it('should reject non-numeric initialPercentage', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion1,
          toVersion: testVersion2,
          initialPercentage: 'not-a-number',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    it('should accept string number initialPercentage', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion1,
          toVersion: testVersion2,
          initialPercentage: '25',
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.migration.rolloutPercentage).toBe(25);
    });
  });

  describe('User Routing', () => {
    it('should route users deterministically based on percentage', async () => {
      const usersToTest = 100;
      const routedToV2 = [];
      const routedToV1 = [];

      for (let i = 0; i < usersToTest; i++) {
        const userAddress = `GUSER${String(i).padStart(3, '0')}`;
        const response = await request(app)
          .get(`/api/v1/versioning/route/${testContractId}/${userAddress}`)
          .query({ migrationId: testMigrationId });

        expect(response.status).toBe(200);
        expect(response.body.assignedVersion).toBeDefined();

        if (response.body.assignedVersion === testVersion2) {
          routedToV2.push(userAddress);
        } else {
          routedToV1.push(userAddress);
        }
      }

      // Should be approximately 5% to v2
      const v2Percentage = (routedToV2.length / usersToTest) * 100;
      expect(v2Percentage).toBeGreaterThanOrEqual(3);
      expect(v2Percentage).toBeLessThanOrEqual(7);
    });

    it('should return same version for same user', async () => {
      const userAddress = 'GCONSISTENTUSER';

      const response1 = await request(app)
        .get(`/api/v1/versioning/route/${testContractId}/${userAddress}`)
        .query({ migrationId: testMigrationId });

      const response2 = await request(app)
        .get(`/api/v1/versioning/route/${testContractId}/${userAddress}`)
        .query({ migrationId: testMigrationId });

      expect(response1.body.assignedVersion).toBe(response2.body.assignedVersion);
    });
  });

  describe('Migration Progression', () => {
    it('should progress migration to 25%', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/progress-migration')
        .send({
          migrationId: testMigrationId,
          nextPercentage: 25,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.migration.rolloutPercentage).toBe(25);
    });

    it('should progress migration to 50%', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/progress-migration')
        .send({
          migrationId: testMigrationId,
          nextPercentage: 50,
        });

      expect(response.status).toBe(200);
      expect(response.body.migration.rolloutPercentage).toBe(50);
    });

    it('should progress migration to 100%', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/progress-migration')
        .send({
          migrationId: testMigrationId,
          nextPercentage: 100,
        });

      expect(response.status).toBe(200);
      expect(response.body.migration.rolloutPercentage).toBe(100);
    });
  });

  describe('Migration Status', () => {
    it('should retrieve migration status', async () => {
      const response = await request(app)
        .get(`/api/v1/versioning/migration/${testMigrationId}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.migration).toHaveProperty('migration_id');
      expect(response.body.migration).toHaveProperty('distribution');
    });

    it('should return 404 for non-existent migration', async () => {
      const response = await request(app)
        .get('/api/v1/versioning/migration/nonexistent-migration');

      expect(response.status).toBe(404);
    });
  });

  describe('Metrics Recording', () => {
    it('should record version metrics', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/record-metric')
        .send({
          versionId: testVersion2,
          metricName: 'error_rate',
          metricValue: 0.02,
          metadata: { source: 'test' },
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });

    it('should retrieve version metrics', async () => {
      const response = await request(app)
        .get(`/api/v1/versioning/metrics/${testVersion2}/error_rate`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.metrics).toBeInstanceOf(Array);
    });
  });

  describe('Version Listing', () => {
    it('should list all versions for a contract', async () => {
      const response = await request(app)
        .get(`/api/v1/versioning/versions/${testContractId}`);

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.versions).toBeInstanceOf(Array);
      expect(response.body.count).toBeGreaterThanOrEqual(2);
    });

    it('should list active migrations', async () => {
      const response = await request(app)
        .get('/api/v1/versioning/migrations');

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.migrations).toBeInstanceOf(Array);
    });
  });

  describe('Migration Completion', () => {
    it('should complete migration and retire old version', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/complete-migration')
        .send({
          migrationId: testMigrationId,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.migration.status).toBe('completed');
    });
  });

  describe('Migration Rollback', () => {
    let rollbackMigrationId;

    beforeAll(async () => {
      // Create a new migration for rollback testing
      const v3Response = await request(app)
        .post('/api/v1/versioning/deploy-shadow')
        .send({
          contractId: testContractId,
          wasmHash: VALID_WASM_HASH_3,
          deployedBy: 'GDEPLOYER',
        });

      const testVersion3 = v3Response.body.version.versionId;

      const migrationResponse = await request(app)
        .post('/api/v1/versioning/start-migration')
        .send({
          fromVersion: testVersion2,
          toVersion: testVersion3,
          initialPercentage: 5,
        });

      rollbackMigrationId = migrationResponse.body.migration.migrationId;
    });

    it('should rollback migration with reason', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/rollback-migration')
        .send({
          migrationId: rollbackMigrationId,
          reason: 'High error rate detected in canary',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.migration.status).toBe('rolled_back');
      expect(response.body.migration.reason).toBe('High error rate detected in canary');
    });

    it('should reject rollback without reason', async () => {
      const response = await request(app)
        .post('/api/v1/versioning/rollback-migration')
        .send({
          migrationId: rollbackMigrationId,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });
  });
});
