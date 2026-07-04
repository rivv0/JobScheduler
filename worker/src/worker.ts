import dotenv from 'dotenv';
import os from 'os';
import crypto from 'crypto';
import { getClient, query, calculateRetryDelay, redis } from 'shared';

dotenv.config();

let API_URL = process.env.API_URL || 'http://localhost:5001';
if (API_URL.includes('localhost:5000') || API_URL.includes('127.0.0.1:5000')) {
  API_URL = API_URL.replace(':5000', ':5001');
}
const POLL_INTERVAL_MS = parseInt(process.env.POLL_INTERVAL_MS || '1000');
const HEARTBEAT_INTERVAL_MS = parseInt(process.env.HEARTBEAT_INTERVAL_MS || '5000');
const WORKER_CONCURRENCY = parseInt(process.env.WORKER_CONCURRENCY || '10');

const WORKER_ID = crypto.randomUUID();
const HOSTNAME = os.hostname();
const PROCESS_ID = process.pid;

let isDraining = false;
const activeJobs = new Map<string, { startedAt: Date; timer: NodeJS.Timeout | null }>();

// Simple Handler Registry
const handlers: Record<string, (payload: any, log: (msg: string) => Promise<void>) => Promise<any>> = {
  send_email: async (payload, log) => {
    await log(`Sending email to ${payload.to || 'recipient@example.com'} with subject "${payload.subject || 'No Subject'}"`);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // Simulate delay
    if (Math.random() < 0.1) {
      throw new Error('SMTP connection timed out temporarily');
    }
    await log('Email sent successfully!');
    return { sent: true, timestamp: new Date() };
  },

  process_payment: async (payload, log) => {
    await log(`Processing payment for client ${payload.clientId || 'unknown'} of amount $${payload.amount || 0}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await log('Payment processed and settled.');
    return { status: 'settled', transactionId: crypto.randomUUID() };
  },

  fail_always: async (payload, log) => {
    await log('Executing task that always fails...');
    await new Promise((resolve) => setTimeout(resolve, 500));
    throw new Error('Critical error: Database constraint violated or API endpoint offline');
  },

  heavy_computation: async (payload, log) => {
    await log('Starting intensive CPU simulation task...');
    await new Promise((resolve) => setTimeout(resolve, 4000));
    await log('Computation complete.');
    return { result: 42 };
  },

  send_system_alert: async (payload, log) => {
    await log(`[Alert Daemon] Service alert received for "${payload.service || 'unknown'}" [Severity: ${payload.severity || 'info'}]: ${payload.message || 'No description'}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await log('Alert notified to ops channel.');
    return { notified: true };
  },

  process_video: async (payload, log) => {
    await log(`[Transcoder] Processing video asset "${payload.assetId || 'unknown'}" to ${payload.resolution || '1080p'} resolution using ${payload.codec || 'h264'}...`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await log('Transcoding complete.');
    return { status: 'success', resolution: payload.resolution };
  }
};

/**
 * Helper to log messages directly to the job_logs table
 */
async function logToJob(jobId: string, message: string, level: 'info' | 'warn' | 'error' = 'info', executionId?: string) {
  try {
    await query(
      'INSERT INTO job_logs (job_id, execution_id, level, message) VALUES ($1, $2, $3, $4)',
      [jobId, executionId || null, level, message]
    );
  } catch (err) {
    console.error(`Failed to write job log: ${err}`);
  }
}

/**
 * Registers the worker with the API on boot
 */
async function registerWorker() {
  const maxAttempts = 15;
  let attempt = 0;
  while (attempt < maxAttempts) {
    try {
      console.log(`Registering worker ${WORKER_ID} (${HOSTNAME}, pid: ${PROCESS_ID}) at ${API_URL}... (Attempt ${attempt + 1}/${maxAttempts})`);
      const response = await fetch(`${API_URL}/api/workers/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: WORKER_ID,
          hostname: HOSTNAME,
          process_id: PROCESS_ID,
          max_concurrency: WORKER_CONCURRENCY,
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to register worker: ${response.statusText}`);
      }

      const data = await response.json();
      console.log(`Worker registered successfully. Remote state: ${JSON.stringify(data)}`);
      return;
    } catch (err: any) {
      attempt++;
      if (attempt >= maxAttempts) {
        throw err;
      }
      console.warn(`[Worker] API connection failed: ${err.message || err}. Retrying in 2 seconds...`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

/**
 * Sends heartbeat updates to the API
 */
async function sendHeartbeat() {
  try {
    // Calculate simulated CPU and Memory usage
    const cpuUsage = Math.random() * 50; // simulated load percentage
    const memoryUsage = process.memoryUsage().heapUsed / 1024 / 1024; // MBs used

    const response = await fetch(`${API_URL}/api/workers/${WORKER_ID}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cpu_usage: parseFloat(cpuUsage.toFixed(2)),
        memory_usage: parseFloat(memoryUsage.toFixed(2)),
        active_job_ids: Array.from(activeJobs.keys()),
        current_job_count: activeJobs.size,
      }),
    });

    if (!response.ok) {
      console.warn(`Heartbeat update failed: ${response.statusText}`);
      return;
    }

    const data: any = await response.json();
    // If the server tells us we are draining, trigger graceful shutdown
    if (data.status === 'draining' && !isDraining) {
      console.log('Worker received remote drain signal. Initiating shutdown...');
      await initiateDrain();
    }
  } catch (error) {
    console.error('Error sending heartbeat:', error);
  }
}

/**
 * Claims a single job atomically from a queue, enforcing the queue concurrency limit at the database level.
 */
async function claimSingleJob(queueId: string): Promise<any | null> {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Atomically try to increment the queue's running_count, checking against max_concurrency
    const queueUpdate = await client.query(
      `UPDATE queues 
       SET running_count = running_count + 1 
       WHERE id = $1 AND running_count < max_concurrency 
       RETURNING max_concurrency`,
      [queueId]
    );

    if (queueUpdate.rows.length === 0) {
      // Concurrency limit reached for this queue, rollback and return null
      await client.query('ROLLBACK');
      return null;
    }

    // 2. Atomically select and claim 1 job using FOR UPDATE SKIP LOCKED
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
      [WORKER_ID, queueId]
    );

    if (claimRes.rows.length === 0) {
      // No jobs ready to claim. Revert the concurrency slot reservation.
      await client.query(
        `UPDATE queues 
         SET running_count = GREATEST(0, running_count - 1) 
         WHERE id = $1`,
        [queueId]
      );
      await client.query('COMMIT');
      return null;
    }

    await client.query('COMMIT');
    return claimRes.rows[0];
  } catch (error) {
    await client.query('ROLLBACK');
    console.error(`Error claiming job from queue ${queueId}:`, error);
    return null;
  } finally {
    client.release();
  }
}

/**
 * Claims jobs from a queue up to a limit
 */
async function claimJobs(queueId: string, limit: number): Promise<any[]> {
  const claimed: any[] = [];
  for (let i = 0; i < limit; i++) {
    const job = await claimSingleJob(queueId);
    if (!job) break;
    claimed.push(job);
  }
  return claimed;
}

/**
 * Processes a single job
 */
async function processJob(job: any) {
  activeJobs.set(job.id, { startedAt: new Date(), timer: null });
  const attemptNumber = job.attempt_count + 1;

  // Insert Job Execution record
  const client = await getClient();
  let executionId: string | undefined = undefined;

  try {
    // 1. Transition status from claimed to running
    await client.query(
      `UPDATE jobs SET status = 'running', attempt_count = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
      [attemptNumber, job.id]
    );

    const execResult = await client.query(
      `INSERT INTO job_executions (job_id, worker_id, attempt_number, started_at, status)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP, 'failure') -- Default to failure until marked successful
       RETURNING id`,
      [job.id, WORKER_ID, attemptNumber]
    );
    executionId = execResult.rows[0].id;
  } catch (error) {
    console.error(`Failed to initialize job execution record: ${error}`);
    activeJobs.delete(job.id);
    client.release();
    return;
  } finally {
    client.release();
  }

  const logHelper = async (msg: string) => {
    await logToJob(job.id, msg, 'info', executionId || undefined);
    console.log(`[Job ${job.id}] ${msg}`);
  };

  await logToJob(job.id, `Starting execution attempt #${attemptNumber} on worker ${HOSTNAME}`, 'info', executionId);

  let success = false;
  let finalResult: any = null;
  let errorMsg = '';
  let errorStack = '';
  const startTime = Date.now();

  try {
    const handler = handlers[job.type];
    if (!handler) {
      throw new Error(`No worker handler registered for job type: ${job.type}`);
    }

    // Execute handler
    finalResult = await handler(job.payload, logHelper);
    success = true;
  } catch (err: any) {
    success = false;
    errorMsg = err.message || 'Unknown error occurred during execution';
    errorStack = err.stack || '';
  }

  const durationMs = Date.now() - startTime;
  const finishTime = new Date();

  // Finalize execution state
  const finalizeClient = await getClient();
  try {
    await finalizeClient.query('BEGIN');

    if (success) {
      // 1. Update job to completed
      await finalizeClient.query(
        `UPDATE jobs SET status = 'completed', claimed_by = NULL, claimed_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
        [job.id]
      );

      // 2. Update execution status to success
      await finalizeClient.query(
        `UPDATE job_executions 
         SET finished_at = CURRENT_TIMESTAMP, status = 'success', duration_ms = $1 
         WHERE id = $2`,
        [durationMs, executionId]
      );

      await logToJob(job.id, `Job completed successfully in ${durationMs}ms`, 'info', executionId);

      // If batch exists, update progress
      if (job.batch_id) {
        await updateBatchProgress(finalizeClient, job.batch_id, true);
      }

      // If there are dependent jobs waiting on this parent_job_id, promote them
      await finalizeClient.query(
        `UPDATE jobs SET status = 'queued', run_at = CURRENT_TIMESTAMP WHERE parent_job_id = $1 AND status = 'scheduled'`,
        [job.id]
      );
    } else {
      // Handle failure (retry or move to DLQ)
      await logToJob(job.id, `Job execution failed with error: ${errorMsg}`, 'error', executionId);

      // Fetch queue's default policy or job's policy
      let policyResult;
      if (job.retry_policy_id) {
        policyResult = await finalizeClient.query('SELECT * FROM retry_policies WHERE id = $1', [job.retry_policy_id]);
      } else {
        policyResult = await finalizeClient.query(
          `SELECT rp.* FROM retry_policies rp
           INNER JOIN queues q ON q.default_retry_policy_id = rp.id
           WHERE q.id = $1`,
          [job.queue_id]
        );
      }

      const policy = policyResult.rows[0];
      const maxAttempts = policy ? policy.max_attempts : job.max_attempts;

      // Update execution status to failure
      await finalizeClient.query(
        `UPDATE job_executions 
         SET finished_at = CURRENT_TIMESTAMP, status = 'failure', error_message = $1, error_stack = $2, duration_ms = $3
         WHERE id = $4`,
        [errorMsg, errorStack, durationMs, executionId]
      );

      if (attemptNumber < maxAttempts) {
        // Retry policy math
        const retryPolicy = policy || {
          strategy: 'exponential',
          max_attempts: maxAttempts,
          base_delay_ms: 1000,
          max_delay_ms: 10000,
          backoff_multiplier: 2.0
        };
        const delayMs = calculateRetryDelay(retryPolicy, attemptNumber);
        const nextRunAt = new Date(Date.now() + delayMs);

        // Put back in queued state
        await finalizeClient.query(
          `UPDATE jobs 
           SET status = 'queued', 
               run_at = $1, 
               claimed_by = NULL, 
               claimed_at = NULL, 
               updated_at = CURRENT_TIMESTAMP 
           WHERE id = $2`,
          [nextRunAt, job.id]
        );

        await logToJob(job.id, `Job rescheduled for retry in ${delayMs}ms (at ${nextRunAt.toISOString()})`, 'info', executionId);
      } else {
        // Move to DLQ
        await finalizeClient.query(
          `UPDATE jobs SET status = 'dead_letter', claimed_by = NULL, claimed_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [job.id]
        );

        await finalizeClient.query(
          `INSERT INTO dead_letter_queue (original_job_id, queue_id, payload, final_error, total_attempts, moved_at)
           VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)`,
          [job.id, job.queue_id, JSON.stringify(job.payload), errorMsg, attemptNumber]
        );

        await logToJob(job.id, `Job exhausted all attempts (${maxAttempts}). Moved to Dead Letter Queue (DLQ).`, 'error', executionId);

        // Update batch progress with failure
        if (job.batch_id) {
          await updateBatchProgress(finalizeClient, job.batch_id, false);
        }
      }
    }

    // Release queue concurrency slot atomically
    await finalizeClient.query(
      `UPDATE queues 
       SET running_count = GREATEST(0, running_count - 1) 
       WHERE id = $1`,
      [job.queue_id]
    );

    await finalizeClient.query('COMMIT');

    // Notify of changes
    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'job.status_changed',
      payload: { jobId: job.id, queueId: job.queue_id, status: success ? 'completed' : (attemptNumber < job.max_attempts ? 'queued' : 'dead_letter') }
    })).catch(() => { });

  } catch (error) {
    await finalizeClient.query('ROLLBACK');
    console.error(`Failed to finalize job state updates for ${job.id}:`, error);
  } finally {
    finalizeClient.release();
    activeJobs.delete(job.id);
  }
}

/**
 * Updates batch execution statistics
 */
async function updateBatchProgress(client: any, batchId: string, isSuccess: boolean) {
  try {
    const field = isSuccess ? 'completed_jobs' : 'failed_jobs';

    // Increment completed or failed
    const updateResult = await client.query(
      `UPDATE batches 
       SET ${field} = ${field} + 1 
       WHERE id = $1 
       RETURNING *`,
      [batchId]
    );

    const batch = updateResult.rows[0];

    // Check if batch is completed
    const processedJobs = batch.completed_jobs + batch.failed_jobs;
    if (processedJobs >= batch.total_jobs) {
      const finalStatus = batch.failed_jobs > 0 ? 'partial_failure' : 'completed';
      await client.query(
        `UPDATE batches SET status = $1 WHERE id = $2`,
        [finalStatus, batchId]
      );
    }
  } catch (err) {
    console.error(`Failed to update batch progress for batch ${batchId}:`, err);
  }
}

/**
 * Main polling iteration loop
 */
async function pollQueues() {
  if (isDraining) return;

  const freeSlots = WORKER_CONCURRENCY - activeJobs.size;
  if (freeSlots <= 0) {
    // Worker is fully occupied, check again next poll
    setTimeout(pollQueues, POLL_INTERVAL_MS);
    return;
  }

  try {
    // 1. Fetch unpaused queues
    const queuesRes = await query('SELECT * FROM queues WHERE is_paused = false ORDER BY priority DESC');

    for (const queue of queuesRes.rows) {
      // Calculate how many we can claim based on queue's concurrency limits
      const runningRes = await query(
        `SELECT COUNT(*) FROM jobs WHERE queue_id = $1 AND status = 'running'`,
        [queue.id]
      );
      const activeQueueCount = parseInt(runningRes.rows[0].count);
      const queueHeadroom = queue.max_concurrency - activeQueueCount;

      if (queueHeadroom <= 0) {
        continue; // Queue limit hit, skip to next queue
      }

      // Max we can claim is minimum of worker slots and queue headroom
      const claimLimit = Math.min(freeSlots, queueHeadroom);
      if (claimLimit <= 0) break; // Worker full

      const claimed = await claimJobs(queue.id, claimLimit);
      if (claimed.length > 0) {
        console.log(`Claimed ${claimed.length} jobs from queue: ${queue.name}`);
        for (const job of claimed) {
          // Process job asynchronously
          processJob(job).catch((err) => {
            console.error(`Critical processJob unhandled exception for job ${job.id}:`, err);
          });
        }

        // Break out of loop to re-poll and re-evaluate slot capacities
        break;
      }
    }
  } catch (error) {
    console.error('Error polling queues:', error);
  }

  setTimeout(pollQueues, POLL_INTERVAL_MS);
}

/**
 * Shutdown routines
 */
async function initiateDrain() {
  if (isDraining) return;
  isDraining = true;
  console.log('Worker entering DRAINING state. Stopping polls...');

  // Update status to draining
  await query("UPDATE workers SET status = 'draining' WHERE id = $1", [WORKER_ID]).catch(() => { });

  // Wait for jobs to finish
  const checkInterval = setInterval(async () => {
    console.log(`Draining... ${activeJobs.size} in-flight jobs remaining.`);
    if (activeJobs.size === 0) {
      clearInterval(checkInterval);
      await finishDeregistration();
    }
  }, 1000);

  // Force shutdown timeout: 10s
  setTimeout(async () => {
    clearInterval(checkInterval);
    console.log('Force timeout reached during drain. Terminating remaining jobs.');
    await finishDeregistration();
  }, 10000);
}

async function finishDeregistration() {
  console.log('Deregistering worker...');
  try {
    await query("UPDATE workers SET status = 'dead', last_heartbeat_at = CURRENT_TIMESTAMP WHERE id = $1", [WORKER_ID]);
    console.log('Worker marked dead. Exit.');
  } catch (err) {
    console.error('Failed to update worker status to dead:', err);
  } finally {
    process.exit(0);
  }
}

// Start Worker
async function run() {
  try {
    await registerWorker();

    // Start Polling
    setTimeout(pollQueues, POLL_INTERVAL_MS);

    // Start Heartbeats
    setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    console.log(`Worker daemon running and listening for jobs...`);

    // Graceful shutdown listeners
    process.on('SIGTERM', async () => {
      console.log('Received SIGTERM. Shutting down gracefully.');
      await initiateDrain();
    });

    process.on('SIGINT', async () => {
      console.log('Received SIGINT. Shutting down gracefully.');
      await initiateDrain();
    });

  } catch (error) {
    console.error('Fatal worker startup error:', error);
    process.exit(1);
  }
}

run();
