import { getClient, query } from '../db/client.js';
import crypto from 'crypto';

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`❌ Assertion failed: ${msg}`);
    process.exit(1);
  }
}

async function run() {
  console.log('--- Running Queue Concurrency Limit Load Tests ---');

  // 1. Fetch or create a test queue and set max_concurrency to 3
  const queueRes = await query('SELECT id FROM queues LIMIT 1');
  if (queueRes.rows.length === 0) {
    console.error('No queues found in database. Run database seed or start API first.');
    process.exit(1);
  }
  const queueId = queueRes.rows[0].id;
  
  await query('UPDATE queues SET max_concurrency = 3, running_count = 0 WHERE id = $1', [queueId]);
  console.log(`Configured queue ${queueId} max_concurrency = 3 and reset running_count = 0.`);

  // 2. Clear old jobs on this queue and seed 15 jobs
  await query("DELETE FROM jobs WHERE queue_id = $1 AND status IN ('queued', 'claimed', 'running')", [queueId]);
  
  for (let i = 0; i < 15; i++) {
    await query(
      `INSERT INTO jobs (queue_id, type, payload, status, run_at, max_attempts)
       VALUES ($1, $2, $3, 'queued', CURRENT_TIMESTAMP, 3)`,
      [queueId, 'heavy_computation', JSON.stringify({ index: i })]
    );
  }
  console.log('Seeded 15 jobs to queue.');

  // 3. Define the atomic claiming runner simulating concurrent worker requests
  const workerIds = Array.from({ length: 15 }, () => crypto.randomUUID());
  
  // Register these mock workers in the database to satisfy the foreign key constraint
  for (const workerId of workerIds) {
    await query(
      `INSERT INTO workers (id, hostname, process_id, max_concurrency, status) 
       VALUES ($1, $2, 12345, 10, 'idle')`,
      [workerId, `mock-worker-${workerId.slice(0, 8)}`]
    );
  }
  
  console.log('Simulating 15 workers claiming jobs in parallel...');
  const claimResults = await Promise.all(
    workerIds.map(async (workerId) => {
      const client = await getClient();
      try {
        await client.query('BEGIN');

        // Atomically increment queues.running_count
        const queueUpdate = await client.query(
          `UPDATE queues 
           SET running_count = running_count + 1 
           WHERE id = $1 AND running_count < max_concurrency 
           RETURNING max_concurrency`,
          [queueId]
        );

        if (queueUpdate.rows.length === 0) {
          await client.query('ROLLBACK');
          return { claimed: false, job: null };
        }

        // Claim 1 job
        const claimRes = await client.query(
          `UPDATE jobs 
           SET status = 'claimed', 
               claimed_by = $1, 
               claimed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP 
           WHERE id = (
             SELECT id FROM jobs 
             WHERE queue_id = $2 
               AND status = 'queued' 
               AND run_at <= NOW() 
             ORDER BY priority DESC, run_at ASC 
             LIMIT 1 
             FOR UPDATE SKIP LOCKED
           ) 
           RETURNING *`,
          [workerId, queueId]
        );

        if (claimRes.rows.length === 0) {
          // Revert slot reservation
          await client.query(
            `UPDATE queues 
             SET running_count = GREATEST(0, running_count - 1) 
             WHERE id = $1`,
            [queueId]
          );
          await client.query('COMMIT');
          return { claimed: false, job: null };
        }

        await client.query('COMMIT');
        return { claimed: true, job: claimRes.rows[0], workerId };
      } catch (err) {
        await client.query('ROLLBACK');
        return { claimed: false, job: null, error: err };
      } finally {
        client.release();
      }
    })
  );

  const successfulClaims = claimResults.filter(r => r.claimed);
  const errorClaims = claimResults.filter(r => r.error);
  if (errorClaims.length > 0) {
    console.error('Errors during claiming:', errorClaims.map(e => e.error));
  }
  console.log(`Workers claimed ${successfulClaims.length} jobs.`);

  // 4. Verify running_count in database
  const statusRes = await query('SELECT running_count FROM queues WHERE id = $1', [queueId]);
  const runningCount = statusRes.rows[0].running_count;
  console.log(`Database queues.running_count: ${runningCount}`);

  // Assertions
  assert(successfulClaims.length === 3, `Only 3 workers should succeed claiming a job (actual: ${successfulClaims.length})`);
  assert(runningCount === 3, `Queue running_count in DB should be exactly 3 (actual: ${runningCount})`);

  // Cleanup: decrement running_count back to 0
  console.log('Releasing claimed slots...');
  for (const claim of successfulClaims) {
    await query(
      `UPDATE jobs SET status = 'completed', claimed_by = NULL, claimed_at = NULL WHERE id = $1`,
      [claim.job.id]
    );
    await query(
      `UPDATE queues SET running_count = GREATEST(0, running_count - 1) WHERE id = $1`,
      [queueId]
    );
  }

  // Delete mock workers
  await query('DELETE FROM workers WHERE id = ANY($1)', [workerIds]);

  const finalStatusRes = await query('SELECT running_count FROM queues WHERE id = $1', [queueId]);
  const finalRunningCount = finalStatusRes.rows[0].running_count;
  console.log(`Database queues.running_count after release: ${finalRunningCount}`);
  assert(finalRunningCount === 0, `Final running_count in DB should be 0 (actual: ${finalRunningCount})`);

  console.log('✅ Data-layer queue concurrency enforcement verified successfully!');
  process.exit(0);
}

run();
