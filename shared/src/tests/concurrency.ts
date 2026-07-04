import { pool, query, getClient } from '../db/client.js';
import crypto from 'crypto';

const QUEUE_NAME = 'concurrency-test-queue';
const PROJECT_NAME = 'Concurrency Test Project';
const JOB_COUNT = 1000;
const WORKER_COUNT = 20;

async function setupTestEnvironment() {
  console.log('--- Setting Up Test Environment ---');
  
  // Connect and initialize tables just in case
  const dbClient = await getClient();
  try {
    // 1. Create a dummy organization
    const orgResult = await dbClient.query(
      `INSERT INTO organizations (name, slug) 
       VALUES ('Test Org', 'test-org-concurrency') 
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`
    );
    const orgId = orgResult.rows[0].id;

    // 2. Create a dummy user
    const userResult = await dbClient.query(
      `INSERT INTO users (email, password_hash, name, role, org_id) 
       VALUES ('test-runner@example.com', 'dummy_hash', 'Test Runner', 'admin', $1) 
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [orgId]
    );
    const userId = userResult.rows[0].id;

    // 3. Create project
    await dbClient.query('DELETE FROM projects WHERE name = $1 AND org_id = $2', [PROJECT_NAME, orgId]);
    const projectResult = await dbClient.query(
      `INSERT INTO projects (org_id, name, api_key_hash, created_by) 
       VALUES ($1, $2, 'dummy_hash', $3) 
       RETURNING id`,
      [orgId, PROJECT_NAME, userId]
    );
    const projectId = projectResult.rows[0].id;

    // 4. Create Queue
    const queueResult = await dbClient.query(
      `INSERT INTO queues (project_id, name, priority, max_concurrency) 
       VALUES ($1, $2, 0, 100) 
       RETURNING id`,
      [projectId, QUEUE_NAME]
    );
    const queueId = queueResult.rows[0].id;

    return queueId;
  } finally {
    dbClient.release();
  }
}

async function runConcurrencyTest(queueId: string) {
  console.log(`\n--- Seeding ${JOB_COUNT} Jobs ---`);
  const insertValues: string[] = [];
  const insertParams: any[] = [];
  let paramIdx = 1;

  for (let i = 0; i < JOB_COUNT; i++) {
    insertValues.push(`($${paramIdx++}, $${paramIdx++}, $${paramIdx++}, 'queued')`);
    insertParams.push(queueId, 'send_email', JSON.stringify({ index: i }));
  }

  // Batch insert all jobs
  const insertQuery = `
    INSERT INTO jobs (queue_id, type, payload, status)
    VALUES ${insertValues.join(', ')}
  `;
  await query(insertQuery, insertParams);
  console.log(`Seeded ${JOB_COUNT} jobs successfully.`);

  console.log(`\n--- Spawning ${WORKER_COUNT} Concurrent Simulated Worker Loops ---`);
  
  // Track stats
  const workerStats = Array.from({ length: WORKER_COUNT }, (_, i) => ({
    id: crypto.randomUUID(),
    name: `Simulated-Worker-${i}`,
    processedCount: 0,
  }));

  // Register these mock workers in the database to satisfy the foreign key constraint
  for (const w of workerStats) {
    await query(
      `INSERT INTO workers (id, hostname, process_id, max_concurrency, status) 
       VALUES ($1, $2, 12345, 10, 'idle')`,
      [w.id, w.name]
    );
  }

  const startTime = Date.now();

  // Define the worker claiming loop
  const runWorker = async (worker: typeof workerStats[0]) => {
    while (true) {
      const client = await getClient();
      try {
        await client.query('BEGIN');

        // Claim transaction using SELECT FOR UPDATE SKIP LOCKED
        const selectRes = await client.query(
          `SELECT id FROM jobs
           WHERE queue_id = $1
             AND status = 'queued'
             AND run_at <= NOW()
           ORDER BY priority DESC, run_at ASC
           LIMIT 5
           FOR UPDATE SKIP LOCKED`,
          [queueId]
        );

        if (selectRes.rows.length === 0) {
          await client.query('COMMIT');
          break; // No more jobs to process on this queue
        }

        const ids = selectRes.rows.map(r => r.id);

        // Mark claimed
        await client.query(
          `UPDATE jobs 
           SET status = 'claimed', 
               claimed_by = $1, 
               claimed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ANY($2)`,
          [worker.id, ids]
        );

        await client.query('COMMIT');

        // Execute them
        for (const jobId of ids) {
          // Simulate execute sequence: running -> completed
          await client.query(
            `UPDATE jobs SET status = 'running', attempt_count = attempt_count + 1 WHERE id = $1`,
            [jobId]
          );

          // Add execution record
          await client.query(
            `INSERT INTO job_executions (job_id, worker_id, attempt_number, started_at, finished_at, status, duration_ms)
             VALUES ($1, $2, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'success', 5)`,
            [jobId, worker.id]
          );

          await client.query(
            `UPDATE jobs SET status = 'completed', claimed_by = NULL, claimed_at = NULL WHERE id = $1`,
            [jobId]
          );

          worker.processedCount++;
        }

      } catch (error) {
        await client.query('ROLLBACK');
        console.error(`[Worker ${worker.name}] error:`, error);
      } finally {
        client.release();
      }
    }
  };

  // Launch all workers in parallel
  await Promise.all(workerStats.map(w => runWorker(w)));
  
  const durationMs = Date.now() - startTime;
  console.log(`\nWorkers completed processing in ${durationMs}ms.`);

  console.log('\n--- Verifying Database Integrity assertions ---');
  
  // 1. Assert completed jobs count
  const completedJobsRes = await query(
    'SELECT COUNT(*) FROM jobs WHERE queue_id = $1 AND status = \'completed\'',
    [queueId]
  );
  const completedJobs = parseInt(completedJobsRes.rows[0].count);

  // 2. Assert total execution records count
  const executionsRes = await query(
    `SELECT COUNT(*) FROM job_executions 
     WHERE job_id IN (SELECT id FROM jobs WHERE queue_id = $1)`,
    [queueId]
  );
  const totalExecutions = parseInt(executionsRes.rows[0].count);

  // 3. Assert zero duplicate executions
  const duplicatesRes = await query(
    `SELECT job_id, COUNT(*) 
     FROM job_executions 
     WHERE job_id IN (SELECT id FROM jobs WHERE queue_id = $1)
     GROUP BY job_id 
     HAVING COUNT(*) > 1`,
    [queueId]
  );
  const duplicatesCount = duplicatesRes.rows.length;

  console.log(`Total jobs completed: ${completedJobs} (Expected: ${JOB_COUNT})`);
  console.log(`Total execution logs recorded: ${totalExecutions} (Expected: ${JOB_COUNT})`);
  console.log(`Jobs with duplicate executions: ${duplicatesCount} (Expected: 0)`);

  console.log('\nWorker Load Distribution:');
  workerStats.forEach(w => {
    console.log(`  - ${w.name}: processed ${w.processedCount} jobs`);
  });

  // Delete mock workers
  await query('DELETE FROM workers WHERE id = ANY($1)', [workerStats.map(w => w.id)]);

  // Verify assertions
  if (completedJobs !== JOB_COUNT || totalExecutions !== JOB_COUNT || duplicatesCount !== 0) {
    console.error('\n❌ CONCURRENCY VERIFICATION FAILURE: Locking assertions violated!');
    process.exit(1);
  } else {
    console.log('\n✅ CONCURRENCY VERIFICATION SUCCESS: All jobs claimed exactly once with zero duplicate executions!');
  }
}

async function run() {
  try {
    const queueId = await setupTestEnvironment();
    await runConcurrencyTest(queueId);
    process.exit(0);
  } catch (error) {
    console.error('Test execution error:', error);
    process.exit(1);
  }
}

run();
