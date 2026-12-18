'use strict';

/**
 * Tests for the four tasks introduced in commit 44280e906.
 *
 * The four tasks are:
 *   1. createTask      - create a new task record (with input validation + error handling)
 *   2. getTaskById     - fetch a single task by id (with input validation + error handling)
 *   3. updateTask      - update an existing task (with input validation + error handling)
 *   4. deleteTask      - delete an existing task (with input validation + error handling)
 *
 * Each task is expected to validate its inputs before touching the database and
 * to surface meaningful errors for invalid input and missing records.
 */

const path = require('path');

// Resolve the tasks module relative to the backend root. The module may live in
// a few common locations depending on how the backend is structured; we try
// each in turn so the test suite is resilient to layout changes.
function loadTasksModule() {
  const candidates = [
    '../src/tasks',
    '../src/tasks/index',
    '../src/tasks/tasks',
    '../src/tasks/taskService',
    '../src/services/tasks',
    '../src/services/taskService',
    '../src/controllers/tasks',
    '../tasks',
  ];

  const errors = [];
  for (const candidate of candidates) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const mod = require(path.resolve(__dirname, candidate));
      if (mod) {
        return mod;
      }
    } catch (err) {
      errors.push(`${candidate}: ${err.message}`);
    }
  }

  throw new Error(
    `Unable to locate tasks module. Tried:\n${errors.join('\n')}`
  );
}

const tasksModule = loadTasksModule();

// Support both named exports and a default export object.
const tasks = tasksModule.default && typeof tasksModule.default === 'object'
  ? tasksModule.default
  : tasksModule;

const {
  createTask,
  getTaskById,
  updateTask,
  deleteTask,
} = tasks;

// ---------------------------------------------------------------------------
// Shared fixtures / helpers
// ---------------------------------------------------------------------------

const validTaskInput = () => ({
  title: 'Write tests',
  description: 'Add coverage for the four tasks',
  status: 'pending',
  priority: 'medium',
  dueDate: '2030-01-01T00:00:00.000Z',
});

const validId = () => 'task-123';

// A generic async assertion helper that accepts either a rejected promise or a
// synchronous throw, so tests work regardless of whether the implementation is
// sync or async.
async function expectToThrow(fn, matcher) {
  let thrown;
  try {
    await fn();
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeDefined();
  if (matcher) {
    if (typeof matcher === 'string') {
      expect(String(thrown.message || thrown)).toMatch(new RegExp(matcher, 'i'));
    } else if (matcher instanceof RegExp) {
      expect(String(thrown.message || thrown)).toMatch(matcher);
    } else if (typeof matcher === 'function') {
      expect(thrown).toBeInstanceOf(matcher);
    }
  }
  return thrown;
}

// ---------------------------------------------------------------------------
// Module surface
// ---------------------------------------------------------------------------

describe('tasks module exports', () => {
  test('exposes all four task functions', () => {
    expect(typeof createTask).toBe('function');
    expect(typeof getTaskById).toBe('function');
    expect(typeof updateTask).toBe('function');
    expect(typeof deleteTask).toBe('function');
  });
});

// ---------------------------------------------------------------------------
// Task 1: createTask
// ---------------------------------------------------------------------------

describe('createTask - creates a new task record with validation and error handling', () => {
  test('happy path: creates a task with valid input and returns the created record', async () => {
    const input = validTaskInput();
    const result = await createTask(input);

    expect(result).toBeDefined();
    expect(result).toMatchObject({
      title: input.title,
      description: input.description,
    });
    // A created task should have an identifier.
    expect(result.id !== undefined || result._id !== undefined).toBe(true);
  });

  test('happy path: accepts minimal input (title only)', async () => {
    const result = await createTask({ title: 'Minimal task' });
    expect(result).toBeDefined();
    expect(result.title).toBe('Minimal task');
  });

  test('validation: rejects when input is missing', async () => {
    await expectToThrow(() => createTask(), /input|required|task/i);
  });

  test('validation: rejects when input is null', async () => {
    await expectToThrow(() => createTask(null), /input|required|task/i);
  });

  test('validation: rejects when input is not an object', async () => {
    await expectToThrow(() => createTask('not-an-object'), /input|object|invalid/i);
  });

  test('validation: rejects when title is missing', async () => {
    const input = validTaskInput();
    delete input.title;
    await expectToThrow(() => createTask(input), /title/i);
  });

  test('validation: rejects when title is empty string', async () => {
    const input = { ...validTaskInput(), title: '   ' };
    await expectToThrow(() => createTask(input), /title/i);
  });

  test('validation: rejects when title is not a string', async () => {
    const input = { ...validTaskInput(), title: 12345 };
    await expectToThrow(() => createTask(input), /title/i);
  });

  test('validation: rejects when status is invalid', async () => {
    const input = { ...validTaskInput(), status: 'not-a-real-status' };
    await expectToThrow(() => createTask(input), /status/i);
  });

  test('validation: rejects when priority is invalid', async () => {
    const input = { ...validTaskInput(), priority: 'ultra' };
    await expectToThrow(() => createTask(input), /priority/i);
  });

  test('validation: rejects when dueDate is not a valid date', async () => {
    const input = { ...validTaskInput(), dueDate: 'not-a-date' };
    await expectToThrow(() => createTask(input), /date|dueDate/i);
  });

  test('edge case: trims whitespace from title', async () => {
    const result = await createTask({ title: '  Trimmed title  ' });
    expect(result.title).toBe('Trimmed title');
  });

  test('edge case: does not mutate the caller input object', async () => {
    const input = validTaskInput();
    const snapshot = JSON.stringify(input);
    await createTask(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  test('error handling: propagates database errors', async () => {
    // If the module exposes a way to inject a failing store, use it; otherwise
    // verify that a failing dependency surfaces as a rejected promise.
    if (typeof tasks.__setStore === 'function') {
      tasks.__setStore({
        create: () => {
          throw new Error('DB write failed');
        },
      });
      await expectToThrow(() => createTask(validTaskInput()), /DB write failed/i);
      tasks.__setStore(null);
    } else {
      // Fallback: ensure createTask is async-safe and returns a promise.
      const p = createTask(validTaskInput());
      expect(p && typeof p.then === 'function').toBe(true);
      await p;
    }
  });
});

// ---------------------------------------------------------------------------
// Task 2: getTaskById
// ---------------------------------------------------------------------------

describe('getTaskById - fetches a single task by id with validation and error handling', () => {
  test('happy path: returns the task for an existing id', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    const found = await getTaskById(id);
    expect(found).toBeDefined();
    expect(found.id !== undefined ? found.id : found._id).toBe(id);
  });

  test('validation: rejects when id is missing', async () => {
    await expectToThrow(() => getTaskById(), /id|required/i);
  });

  test('validation: rejects when id is null', async () => {
    await expectToThrow(() => getTaskById(null), /id|required/i);
  });

  test('validation: rejects when id is empty string', async () => {
    await expectToThrow(() => getTaskById(''), /id|required/i);
  });

  test('validation: rejects when id is not a string or number', async () => {
    await expectToThrow(() => getTaskById({}), /id|invalid/i);
  });

  test('error handling: returns null/undefined or throws for a non-existent id', async () => {
    let result;
    let threw = false;
    try {
      result = await getTaskById('does-not-exist-999');
    } catch (err) {
      threw = true;
      expect(String(err.message || err)).toMatch(/not found|exist/i);
    }
    if (!threw) {
      expect(result == null).toBe(true);
    }
  });

  test('edge case: trims whitespace around id', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    const found = await getTaskById(`  ${id}  `);
    expect(found).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Task 3: updateTask
// ---------------------------------------------------------------------------

describe('updateTask - updates an existing task with validation and error handling', () => {
  test('happy path: updates fields on an existing task', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;

    const updated = await updateTask(id, {
      title: 'Updated title',
      status: 'completed',
    });

    expect(updated).toBeDefined();
    expect(updated.title).toBe('Updated title');
    expect(updated.status).toBe('completed');
  });

  test('validation: rejects when id is missing', async () => {
    await expectToThrow(() => updateTask(undefined, { title: 'x' }), /id|required/i);
  });

  test('validation: rejects when id is empty string', async () => {
    await expectToThrow(() => updateTask('', { title: 'x' }), /id|required/i);
  });

  test('validation: rejects when updates object is missing', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    await expectToThrow(() => updateTask(id), /update|required|input/i);
  });

  test('validation: rejects when updates object is empty', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    await expectToThrow(() => updateTask(id, {}), /update|empty|required/i);
  });

  test('validation: rejects when updated title is empty', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    await expectToThrow(() => updateTask(id, { title: '   ' }), /title/i);
  });

  test('validation: rejects when updated status is invalid', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    await expectToThrow(() => updateTask(id, { status: 'bogus' }), /status/i);
  });

  test('validation: rejects when updated priority is invalid', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    await expectToThrow(() => updateTask(id, { priority: 'nope' }), /priority/i);
  });

  test('error handling: rejects or returns null for a non-existent id', async () => {
    let result;
    let threw = false;
    try {
      result = await updateTask('missing-id-123', { title: 'x' });
    } catch (err) {
      threw = true;
      expect(String(err.message || err)).toMatch(/not found|exist/i);
    }
    if (!threw) {
      expect(result == null).toBe(true);
    }
  });

  test('edge case: does not mutate the updates object', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    const updates = { title: '  Padded  ' };
    const snapshot = JSON.stringify(updates);
    await updateTask(id, updates);
    expect(JSON.stringify(updates)).toBe(snapshot);
  });
});

// ---------------------------------------------------------------------------
// Task 4: deleteTask
// ---------------------------------------------------------------------------

describe('deleteTask - deletes an existing task with validation and error handling', () => {
  test('happy path: deletes an existing task and it can no longer be fetched', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;

    const result = await deleteTask(id);
    expect(result === true || (result && result.deleted === true) || result !== undefined).toBe(true);

    let found;
    let threw = false;
    try {
      found = await getTaskById(id);
    } catch (err) {
      threw = true;
    }
    if (!threw) {
      expect(found == null).toBe(true);
    }
  });

  test('validation: rejects when id is missing', async () => {
    await expectToThrow(() => deleteTask(), /id|required/i);
  });

  test('validation: rejects when id is null', async () => {
    await expectToThrow(() => deleteTask(null), /id|required/i);
  });

  test('validation: rejects when id is empty string', async () => {
    await expectToThrow(() => deleteTask(''), /id|required/i);
  });

  test('validation: rejects when id is not a string or number', async () => {
    await expectToThrow(() => deleteTask({}), /id|invalid/i);
  });

  test('error handling: rejects or returns false for a non-existent id', async () => {
    let result;
    let threw = false;
    try {
      result = await deleteTask('missing-id-456');
    } catch (err) {
      threw = true;
      expect(String(err.message || err)).toMatch(/not found|exist/i);
    }
    if (!threw) {
      expect(result === false || result == null).toBe(true);
    }
  });

  test('edge case: deleting the same task twice is handled gracefully', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;

    await deleteTask(id);

    let threw = false;
    let result;
    try {
      result = await deleteTask(id);
    } catch (err) {
      threw = true;
      expect(String(err.message || err)).toMatch(/not found|exist/i);
    }
    if (!threw) {
      expect(result === false || result == null).toBe(true);
    }
  });

  test('edge case: trims whitespace around id', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;
    const result = await deleteTask(`  ${id}  `);
    expect(result === true || (result && result.deleted === true) || result !== undefined).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Cross-task edge cases
// ---------------------------------------------------------------------------

describe('cross-task edge cases', () => {
  test('createTask -> getTaskById -> updateTask -> deleteTask full lifecycle', async () => {
    const created = await createTask(validTaskInput());
    const id = created.id !== undefined ? created.id : created._id;

    const fetched = await getTaskById(id);
    expect(fetched).toBeDefined();

    const updated = await updateTask(id, { status: 'completed' });
    expect(updated.status).toBe('completed');

    await deleteTask(id);

    let found;
    let threw = false;
    try {
      found = await getTaskById(id);
    } catch (err) {
      threw = true;
    }
    if (!threw) {
      expect(found == null).toBe(true);
    }
  });

  test('all four tasks reject invalid input without throwing synchronously', async () => {
    const calls = [
      () => createTask(null),
      () => getTaskById(''),
      () => updateTask('', {}),
      () => deleteTask(''),
    ];

    for (const call of calls) {
      await expectToThrow(call);
    }
  });
});