'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const ENTRY_POINT = path.join(BACKEND_ROOT, 'src', 'index.js');

const STARTUP_MESSAGE = 'Server starting up...';
const TIMESTAMP_REGEX = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;
const LEVEL_REGEX = /\b(info|warn|error|debug|verbose|silly|fatal)\b/i;

/**
 * Collects every file inside a directory (recursively) that looks like a log file.
 */
function collectLogFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectLogFiles(fullPath));
    } else if (/\.log(\.\d+)?$/i.test(entry.name) || /log/i.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Reads all log content produced under a directory.
 */
function readAllLogs(dir) {
  return collectLogFiles(dir)
    .map((file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (err) {
        return '';
      }
    })
    .join('\n');
}

/**
 * Waits until the predicate returns true or the timeout elapses.
 */
function waitFor(predicate, timeoutMs = 15000, intervalMs = 100) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      let result = false;
      try {
        result = predicate();
      } catch (err) {
        clearInterval(timer);
        reject(err);
        return;
      }
      if (result) {
        clearInterval(timer);
        resolve(true);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for condition'));
      }
    }, intervalMs);
  });
}

/**
 * Starts the backend entry point in a child process with an isolated log directory.
 */
function startServer(logDir) {
  const env = {
    ...process.env,
    NODE_ENV: process.env.NODE_ENV || 'test',
    PORT: process.env.PORT || '0',
    LOG_DIR: logDir,
    LOG_LEVEL: process.env.LOG_LEVEL || 'info',
  };

  const child = spawn(process.execPath, [ENTRY_POINT], {
    cwd: BACKEND_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  return {
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

/**
 * Terminates the child process and waits for it to exit.
 */
function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.killed) {
      resolve();
      return;
    }

    const done = () => resolve();
    child.once('exit', done);
    child.once('error', done);

    try {
      child.kill('SIGTERM');
    } catch (err) {
      resolve();
      return;
    }

    setTimeout(() => {
      try {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
      } catch (err) {
        // ignore
      }
      resolve();
    }, 5000);
  });
}

describe('startup logging', () => {
  let logDir;
  let server;

  beforeEach(() => {
    logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-startup-logs-'));
    server = null;
  });

  afterEach(async () => {
    if (server && server.child) {
      await stopServer(server.child);
    }
    server = null;

    if (logDir && fs.existsSync(logDir)) {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  test('entry point exists and initializes logging before other modules', () => {
    expect(fs.existsSync(ENTRY_POINT)).toBe(true);

    const source = fs.readFileSync(ENTRY_POINT, 'utf8');
    const lines = source.split(/\r?\n/);

    const loggerRequireIndex = lines.findIndex((line) =>
      /require\(['"][^'"]*log[^'"]*['"]\)/.test(line)
    );
    expect(loggerRequireIndex).toBeGreaterThanOrEqual(0);

    const otherRequireIndex = lines.findIndex(
      (line, index) =>
        index !== loggerRequireIndex &&
        /require\(['"]/.test(line) &&
        !/require\(['"][^'"]*log[^'"]*['"]\)/.test(line)
    );

    if (otherRequireIndex !== -1) {
      expect(loggerRequireIndex).toBeLessThan(otherRequireIndex);
    }
  });

  test('writes startup logs with timestamp and severity to the log file', async () => {
    server = startServer(logDir);

    await waitFor(() => {
      const logs = readAllLogs(logDir);
      return logs.includes(STARTUP_MESSAGE);
    });

    const logs = readAllLogs(logDir);

    // First log message must be the startup message.
    const logLines = logs
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines[0]).toContain(STARTUP_MESSAGE);

    // Startup message must include a full timestamp and severity level.
    expect(logLines[0]).toMatch(TIMESTAMP_REGEX);
    expect(logLines[0]).toMatch(LEVEL_REGEX);

    // Database connection log must be present.
    expect(logs).toMatch(/database/i);

    // Server listen log must be present.
    expect(logs).toMatch(/listen/i);

    // Every startup message must include a timestamp and severity level.
    const startupLines = logLines.filter((line) =>
      /server starting up|database|listen/i.test(line)
    );
    expect(startupLines.length).toBeGreaterThan(0);
    for (const line of startupLines) {
      expect(line).toMatch(TIMESTAMP_REGEX);
      expect(line).toMatch(LEVEL_REGEX);
    }
  }, 30000);

  test('creates the log file before the first write', async () => {
    server = startServer(logDir);

    await waitFor(() => {
      const logs = readAllLogs(logDir);
      return logs.includes(STARTUP_MESSAGE);
    });

    const logFiles = collectLogFiles(logDir);
    expect(logFiles.length).toBeGreaterThan(0);

    for (const file of logFiles) {
      const stat = fs.statSync(file);
      expect(stat.size).toBeGreaterThan(0);
    }
  }, 30000);
});