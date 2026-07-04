import dotenv from 'dotenv';
import { Cron } from 'croner';
import { getClient, query, acquireLock, releaseLock, redis, calculateRetryDelay } from 'shared';

dotenv.config();

const POLL_INTERVAL_MS = parseInt(process.env.SCHEDULER_POLL_INTERVAL_MS || '2000');
const LOCK_TTL_MS = 5000; // 5 seconds
const LOCK_KEY = 'codity_scheduler_lock';

let isShuttingDown = false;

/**
 * Main promotion routine
 * Promotes due scheduled/recurring jobs into the jobs queue
 */
async function promoteScheduledJobs() {
  if (isShuttingDown) return;

  // 1. Acquire distributed lock so only one scheduler promotion runs at a time
  const lockToken = await acquireLock(LOCK_KEY, LOCK_TTL_MS);
  if (!lockToken) {
    // Another scheduler instance has the lock, skip this tick
    setTimeout(promoteScheduledJobs, POLL_INTERVAL_MS);
    return;
  }

  try {
    const client = await getClient();
    try {
      await client.query('BEGIN');

      // Fetch active scheduled jobs that are due, utilizing SKIP LOCKED to allow multi-replica scheduler concurrency
      const dueScheduledJobs = await client.query(
        `SELECT * FROM scheduled_jobs 
         WHERE is_active = true 
           AND next_run_at <= NOW()
         FOR UPDATE SKIP LOCKED`
      );

      if (dueScheduledJobs.rows.length > 0) {
        console.log(`[Scheduler] Found ${dueScheduledJobs.rows.length} due scheduled jobs to promote.`);

        for (const schedJob of dueScheduledJobs.rows) {
          try {
            // A. Calculate new next_run_at using croner
            const cron = new Cron(schedJob.cron_expression, { timezone: schedJob.timezone || 'UTC' });
            const nextRun = cron.nextRun();
            
            if (!nextRun) {
              // If cron has no next run (e.g. ended), mark inactive
              await client.query(
                `UPDATE scheduled_jobs SET is_active = false WHERE id = $1`,
                [schedJob.id]
              );
              console.log(`[Scheduler] Deactivated cron ${schedJob.id} because it has no future occurrences.`);
              continue;
            }

            // B. Create a new job instance in the jobs table
            const jobResult = await client.query(
              `INSERT INTO jobs (queue_id, type, payload, status, run_at, max_attempts)
               VALUES ($1, $2, $3, 'queued', $4, 3)
               RETURNING id`,
              [
                schedJob.queue_id,
                schedJob.job_type,
                schedJob.payload_template || {},
                schedJob.next_run_at // use the scheduled trigger time as the run_at target
              ]
            );
            const newJobId = jobResult.rows[0].id;

            // C. Update scheduled_job trigger snapshot and set next run time
            await client.query(
              `UPDATE scheduled_jobs 
               SET last_triggered_job_id = $1,
                   next_run_at = $2
               WHERE id = $3`,
              [newJobId, nextRun, schedJob.id]
            );

            // D. Log the creation in job logs
            await client.query(
              'INSERT INTO job_logs (job_id, message, level) VALUES ($1, $2, $3)',
              [newJobId, `Job automatically triggered by scheduler cron subscription ${schedJob.id}`, 'info']
            );

            console.log(`[Scheduler] Promoted scheduled job ${schedJob.id} into job instance ${newJobId}. Next run: ${nextRun.toISOString()}`);

            // Publish job creation update to Redis Pub/Sub for WebSockets
            const redisPublisher = redis.duplicate();
            await redisPublisher.publish('codity_events', JSON.stringify({
              event: 'job.status_changed',
              payload: { jobId: newJobId, queueId: schedJob.queue_id, status: 'queued' }
            })).catch(() => {});

          } catch (cronErr: any) {
            console.error(`[Scheduler] Failed to promote cron job ${schedJob.id}:`, cronErr);
            // Log warning directly to scheduler logs, or mark job inactive if cron expression is invalid
            await client.query(
              `UPDATE scheduled_jobs SET is_active = false WHERE id = $1`,
              [schedJob.id]
            );
          }
        }
      }

      // B. Run active heartbeat reaper loop to reclaim/DLQ stuck jobs from crashed/dead workers
      await reapDeadWorkers(client);

      await client.query('COMMIT');
    } catch (dbErr) {
      await client.query('ROLLBACK');
      console.error('[Scheduler] Database error during promotion transaction:', dbErr);
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[Scheduler] Failed to process promotions:', err);
  } finally {
    // Release lock
    await releaseLock(LOCK_KEY, lockToken).catch((err) => {
      console.error('[Scheduler] Failed to release Redis lock:', err);
    });
  }

  setTimeout(promoteScheduledJobs, POLL_INTERVAL_MS);
}

// Start Scheduler
async function run() {
  console.log('Scheduler process starting up...');
  
  // Start promotion loop
  setTimeout(promoteScheduledJobs, POLL_INTERVAL_MS);
  
  console.log('Scheduler daemon successfully started.');

  // Handle graceful shutdowns
  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`Received ${signal}. Shutting down scheduler gracefully...`);
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

/**
 * Reaps any workers that have not updated their heartbeats in 15 seconds.
 * Reclaims any outstanding claimed or running jobs assigned to them, applying retry policy math,
 * and decrementing the concurrency running counts of affected queues.
 */
async function reapDeadWorkers(client: any) {
  const deadWorkersRes = await client.query(
    `SELECT id, hostname FROM workers 
     WHERE status IN ('idle', 'busy', 'draining') 
       AND last_heartbeat_at < NOW() - INTERVAL '15 seconds'`
  );

  if (deadWorkersRes.rows.length === 0) return;

  console.log(`[Reaper] Found ${deadWorkersRes.rows.length} dead workers to reap.`);

  for (const worker of deadWorkersRes.rows) {
    console.log(`[Reaper] Reaping dead worker ${worker.id} (${worker.hostname})`);

    // 1. Fetch stuck jobs owned by this worker
    const stuckJobsRes = await client.query(
      `SELECT id, queue_id, attempt_count, max_attempts, payload, type, batch_id, retry_policy_id 
       FROM jobs 
       WHERE claimed_by = $1 AND status IN ('claimed', 'running')`,
      [worker.id]
    );

    for (const job of stuckJobsRes.rows) {
      const attemptNumber = job.attempt_count + 1;

      // Resolve retry policy settings
      let policyResult;
      if (job.retry_policy_id) {
        policyResult = await client.query('SELECT * FROM retry_policies WHERE id = $1', [job.retry_policy_id]);
      } else {
        policyResult = await client.query(
          `SELECT rp.* FROM retry_policies rp
           INNER JOIN queues q ON q.default_retry_policy_id = rp.id
           WHERE q.id = $1`,
          [job.queue_id]
        );
      }

      const policy = policyResult.rows[0];
      const maxAttempts = policy ? policy.max_attempts : job.max_attempts;

      // Log failure event for auditing
      await client.query(
        `INSERT INTO job_logs (job_id, message, level) 
         VALUES ($1, $2, 'error')`,
        [job.id, `Worker host died unexpectedly. Job reaped by scheduler.`]
      );

      if (attemptNumber < maxAttempts) {
        // Calculate next run_at with exponential backoff backoff multiplier
        const retryPolicy = policy || {
          strategy: 'exponential',
          max_attempts: maxAttempts,
          base_delay_ms: 1000,
          max_delay_ms: 10000,
          backoff_multiplier: 2.0
        };
        const delayMs = calculateRetryDelay(retryPolicy, attemptNumber);
        const nextRunAt = new Date(Date.now() + delayMs);

        // Requeue the job
        await client.query(
          `UPDATE jobs 
           SET status = 'queued', 
               attempt_count = $1, 
               run_at = $2, 
               claimed_by = NULL, 
               claimed_at = NULL, 
               updated_at = CURRENT_TIMESTAMP 
           WHERE id = $3`,
          [attemptNumber, nextRunAt, job.id]
        );
        console.log(`[Reaper] Requeued job ${job.id} on queue ${job.queue_id} (Attempt ${attemptNumber}/${maxAttempts})`);
      } else {
        // Exceeded maximum attempts, move to Dead Letter Queue (DLQ)
        await client.query(
          `UPDATE jobs 
           SET status = 'dead_letter', 
               attempt_count = $1, 
               claimed_by = NULL, 
               claimed_at = NULL, 
               updated_at = CURRENT_TIMESTAMP 
           WHERE id = $2`,
          [attemptNumber, job.id]
        );

        await client.query(
          `INSERT INTO dead_letter_queue (original_job_id, queue_id, payload, final_error, total_attempts, moved_at)
           VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)`,
          [job.id, job.queue_id, JSON.stringify(job.payload), 'Worker heartbeat timeout: worker process died mid-job.', attemptNumber]
        );

        if (job.batch_id) {
          // Increment failed batch jobs count
          await client.query(
            `UPDATE batches SET failed_jobs = failed_jobs + 1 WHERE id = $1`,
            [job.batch_id]
          );
        }

        console.log(`[Reaper] Moved exhausted job ${job.id} to dead letter queue`);
      }

      // Atomically decrement the queue's running_count to release capacity slot
      await client.query(
        `UPDATE queues 
         SET running_count = GREATEST(0, running_count - 1) 
         WHERE id = $1`,
         [job.queue_id]
      );
    }

    // 2. Mark worker as dead
    await client.query(
      `UPDATE workers SET status = 'dead', last_heartbeat_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [worker.id]
    );
  }
}

run();
