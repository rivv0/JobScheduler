import { Router, Response } from 'express';
import { query, getClient, redis } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// Apply auth middleware to all job routes
router.use(authenticateToken as any);

// POST /api/queues/:id/jobs - Submit a single job
router.post('/queues/:id/jobs', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;
  const { type, payload, run_at, idempotency_key, max_attempts, retry_policy_id, parent_job_id, batch_id } = req.body;

  if (!type) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Job type (handler name) is required' } });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify queue belongs to the user's organization
    const queueCheck = await client.query(
      `SELECT q.id, q.max_concurrency, q.default_retry_policy_id 
       FROM queues q
       INNER JOIN projects p ON q.project_id = p.id
       WHERE q.id = $1 AND p.org_id = $2`,
      [queueId, orgId]
    );

    if (queueCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found' } });
    }

    const queue = queueCheck.rows[0];

    // 2. Check Idempotency Key collision if provided
    if (idempotency_key) {
      const collisionCheck = await client.query(
        'SELECT id, status FROM jobs WHERE queue_id = $1 AND idempotency_key = $2',
        [queueId, idempotency_key]
      );
      if (collisionCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: {
            code: 'ID_COLLISION',
            message: 'A job with this idempotency key already exists in this queue',
            details: { jobId: collisionCheck.rows[0].id, status: collisionCheck.rows[0].status }
          }
        });
      }
    }

    // 3. Resolve parent job if provided (workflow dependency)
    let initialStatus = 'queued';
    if (parent_job_id) {
      // Check parent status
      const parentCheck = await client.query(
        'SELECT status FROM jobs WHERE id = $1',
        [parent_job_id]
      );
      if (parentCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: { code: 'PARENT_JOB_NOT_FOUND', message: 'Parent job not found' } });
      }
      // If parent is not completed, this job status starts as 'scheduled' or holds in queued (will be promoted when parent finishes)
      // We will model parent dependencies by keeping the status as 'scheduled' until parent transitions to completed.
      if (parentCheck.rows[0].status !== 'completed') {
        initialStatus = 'scheduled';
      }
    } else if (run_at && new Date(run_at) > new Date()) {
      initialStatus = 'scheduled';
    }

    // 4. Determine max_attempts
    const resolvedMaxAttempts = max_attempts !== undefined ? max_attempts : 3;

    // 5. Determine retry policy
    const resolvedRetryPolicyId = retry_policy_id || queue.default_retry_policy_id;

    // 6. Insert Job
    const runAtDate = run_at ? new Date(run_at) : new Date();

    const jobResult = await client.query(
      `INSERT INTO jobs 
       (queue_id, type, payload, status, run_at, idempotency_key, max_attempts, retry_policy_id, parent_job_id, batch_id) 
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) 
       RETURNING *`,
      [
        queueId,
        type,
        payload !== undefined ? payload : {},
        initialStatus,
        runAtDate,
        idempotency_key || null,
        resolvedMaxAttempts,
        resolvedRetryPolicyId,
        parent_job_id || null,
        batch_id || null
      ]
    );

    const job = jobResult.rows[0];

    // Log the job submission
    await client.query(
      'INSERT INTO job_logs (job_id, message, level) VALUES ($1, $2, $3)',
      [job.id, `Job submitted with type '${type}'`, 'info']
    );

    await client.query('COMMIT');

    // Notify of state change
    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'job.status_changed',
      payload: { jobId: job.id, queueId, status: job.status }
    })).catch(() => {});

    return res.status(201).json(job);
  } catch (error: any) {
    await client.query('ROLLBACK');
    console.error('Submit job error:', error);

    if (error.code === '23505') {
      try {
        const existingRes = await query(
          'SELECT id, status FROM jobs WHERE queue_id = $1 AND idempotency_key = $2',
          [queueId, idempotency_key]
        );
        if (existingRes.rows.length > 0) {
          return res.status(409).json({
            error: {
              code: 'ID_COLLISION',
              message: 'A job with this idempotency key already exists in this queue',
              details: { jobId: existingRes.rows[0].id, status: existingRes.rows[0].status }
            }
          });
        }
      } catch (checkErr) {
        console.error('Check collision error:', checkErr);
      }
      return res.status(409).json({
        error: {
          code: 'ID_COLLISION',
          message: 'A job with this idempotency key already exists in this queue'
        }
      });
    }

    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: `Failed to submit job: ${error.message || error}` } });
  } finally {
    client.release();
  }
});

// GET /api/queues/:id/jobs - List jobs in a queue with paging/filters
router.get('/queues/:id/jobs', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;
  const { status, type, page = '1', limit = '10', sort = 'desc' } = req.query;

  const pageNum = parseInt(page as string);
  const limitNum = parseInt(limit as string);
  const offset = (pageNum - 1) * limitNum;

  try {
    // Verify ownership
    const queueCheck = await query(
      'SELECT q.id FROM queues q INNER JOIN projects p ON q.project_id = p.id WHERE q.id = $1 AND p.org_id = $2',
      [queueId, orgId]
    );

    if (queueCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found' } });
    }

    const conditions: string[] = ['queue_id = $1'];
    const values: any[] = [queueId];
    let idx = 2;

    if (status) {
      conditions.push(`status = $${idx++}`);
      values.push(status);
    }
    if (type) {
      conditions.push(`type = $${idx++}`);
      values.push(type);
    }

    const whereClause = conditions.join(' AND ');

    // Total Count
    const countResult = await query(
      `SELECT COUNT(*) FROM jobs WHERE ${whereClause}`,
      values
    );
    const total = parseInt(countResult.rows[0].count);

    // Fetch Jobs
    const orderBy = sort === 'asc' ? 'ASC' : 'DESC';
    const limitIdx = idx++;
    const offsetIdx = idx++;
    values.push(limitNum, offset);

    const jobsResult = await query(
      `SELECT * FROM jobs 
       WHERE ${whereClause} 
       ORDER BY created_at ${orderBy} 
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      values
    );

    return res.json({
      data: jobsResult.rows,
      pagination: { total, page: pageNum, limit: limitNum },
    });
  } catch (error) {
    console.error('List jobs error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list jobs' } });
  }
});

// GET /api/jobs/:id - Get detailed job representation with executions and logs
router.get('/jobs/:id', async (req: AuthenticatedRequest, res: Response) => {
  const jobId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    // 1. Verify job exists and belongs to the user's organization
    const jobResult = await query(
      `SELECT j.*, q.name as queue_name, p.name as project_name 
       FROM jobs j
       INNER JOIN queues q ON j.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE j.id = $1 AND p.org_id = $2`,
      [jobId, orgId]
    );

    if (jobResult.rows.length === 0) {
      return res.status(404).json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } });
    }

    const job = jobResult.rows[0];

    // 2. Fetch Job Executions
    const executionsResult = await query(
      'SELECT * FROM job_executions WHERE job_id = $1 ORDER BY attempt_number ASC',
      [jobId]
    );

    // 3. Fetch Job Logs
    const logsResult = await query(
      'SELECT * FROM job_logs WHERE job_id = $1 ORDER BY timestamp ASC',
      [jobId]
    );

    return res.json({
      ...job,
      executions: executionsResult.rows,
      logs: logsResult.rows,
    });
  } catch (error) {
    console.error('Get job detail error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to get job details' } });
  }
});

// POST /api/jobs/:id/retry - Trigger manual retry from dashboard
router.post('/jobs/:id/retry', async (req: AuthenticatedRequest, res: Response) => {
  const jobId = req.params.id;
  const orgId = req.user?.orgId;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify ownership and get job status
    const jobResult = await client.query(
      `SELECT j.* FROM jobs j
       INNER JOIN queues q ON j.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE j.id = $1 AND p.org_id = $2`,
      [jobId, orgId]
    );

    if (jobResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } });
    }

    const job = jobResult.rows[0];

    if (['running', 'claimed'].includes(job.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: { code: 'INVALID_STATE', message: 'Cannot retry a job that is currently active' } });
    }

    // Determine if we need to expand max_attempts (if they've run out)
    const newMaxAttempts = job.attempt_count >= job.max_attempts ? job.attempt_count + 1 : job.max_attempts;

    // Reset status to queued
    const updatedJobResult = await client.query(
      `UPDATE jobs 
       SET status = 'queued',
           claimed_by = NULL,
           claimed_at = NULL,
           max_attempts = $1,
           run_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $2 
       RETURNING *`,
      [newMaxAttempts, jobId]
    );

    const updatedJob = updatedJobResult.rows[0];

    // Log the retry
    await client.query(
      'INSERT INTO job_logs (job_id, message, level) VALUES ($1, $2, $3)',
      [jobId, `Manual job retry triggered via API/Dashboard`, 'info']
    );

    await client.query('COMMIT');

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'job.status_changed',
      payload: { jobId: updatedJob.id, queueId: updatedJob.queue_id, status: 'queued' }
    })).catch(() => {});

    return res.json({ message: 'Job queued for retry successfully', job: updatedJob });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Manual retry error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to retry job' } });
  } finally {
    client.release();
  }
});

// POST /api/jobs/:id/cancel - Cancel a queued or scheduled job
router.post('/jobs/:id/cancel', async (req: AuthenticatedRequest, res: Response) => {
  const jobId = req.params.id;
  const orgId = req.user?.orgId;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify ownership and get status
    const jobResult = await client.query(
      `SELECT j.* FROM jobs j
       INNER JOIN queues q ON j.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE j.id = $1 AND p.org_id = $2`,
      [jobId, orgId]
    );

    if (jobResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } });
    }

    const job = jobResult.rows[0];

    if (['completed', 'failed', 'dead_letter', 'cancelled'].includes(job.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: { code: 'INVALID_STATE', message: 'Job is already in a terminal state' } });
    }

    if (['running', 'claimed'].includes(job.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: { code: 'INVALID_STATE', message: 'Cannot cancel a job that is already running' } });
    }

    // Update status to cancelled
    const updatedJobResult = await client.query(
      `UPDATE jobs 
       SET status = 'cancelled',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 
       RETURNING *`,
      [jobId]
    );

    const updatedJob = updatedJobResult.rows[0];

    // Log the cancellation
    await client.query(
      'INSERT INTO job_logs (job_id, message, level) VALUES ($1, $2, $3)',
      [jobId, `Job was manually cancelled`, 'warn']
    );

    await client.query('COMMIT');

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'job.status_changed',
      payload: { jobId: updatedJob.id, queueId: updatedJob.queue_id, status: 'cancelled' }
    })).catch(() => {});

    return res.json({ message: 'Job cancelled successfully', job: updatedJob });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Cancel job error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to cancel job' } });
  } finally {
    client.release();
  }
});

// POST /api/queues/:id/jobs/batch - Submit a batch of jobs in a transaction
router.post('/queues/:id/jobs/batch', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;
  const { jobs } = req.body; // Array of { type, payload, run_at?, idempotency_key?, max_attempts? }

  if (!Array.isArray(jobs) || jobs.length === 0) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'An array of jobs is required' } });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify queue
    const queueCheck = await client.query(
      `SELECT q.id, q.default_retry_policy_id 
       FROM queues q
       INNER JOIN projects p ON q.project_id = p.id
       WHERE q.id = $1 AND p.org_id = $2`,
      [queueId, orgId]
    );

    if (queueCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found' } });
    }

    const queue = queueCheck.rows[0];

    // 2. Create Batch Row
    const batchResult = await client.query(
      `INSERT INTO batches (queue_id, total_jobs, completed_jobs, failed_jobs, status) 
       VALUES ($1, $2, 0, 0, 'in_progress') 
       RETURNING *`,
      [queueId, jobs.length]
    );
    const batch = batchResult.rows[0];

    // 3. Insert each job in loop
    const insertedJobs: any[] = [];
    
    for (const jobItem of jobs) {
      const { type, payload, run_at, idempotency_key, max_attempts, retry_policy_id } = jobItem;
      
      if (!type) {
        throw new Error("Job item is missing required 'type' field");
      }

      // Check idempotency collision if key present
      if (idempotency_key) {
        const collisionCheck = await client.query(
          'SELECT id FROM jobs WHERE queue_id = $1 AND idempotency_key = $2',
          [queueId, idempotency_key]
        );
        if (collisionCheck.rows.length > 0) {
          throw new Error(`Idempotency key collision on key '${idempotency_key}'`);
        }
      }

      const runAtDate = run_at ? new Date(run_at) : new Date();
      const resolvedMaxAttempts = max_attempts !== undefined ? max_attempts : 3;
      const resolvedRetryPolicyId = retry_policy_id || queue.default_retry_policy_id;

      const jobResult = await client.query(
        `INSERT INTO jobs 
         (queue_id, type, payload, status, run_at, idempotency_key, max_attempts, retry_policy_id, batch_id) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) 
         RETURNING *`,
        [
          queueId,
          type,
          payload !== undefined ? payload : {},
          runAtDate > new Date() ? 'scheduled' : 'queued',
          runAtDate,
          idempotency_key || null,
          resolvedMaxAttempts,
          resolvedRetryPolicyId,
          batch.id
        ]
      );
      insertedJobs.push(jobResult.rows[0]);

      // Log submission
      await client.query(
        'INSERT INTO job_logs (job_id, message, level) VALUES ($1, $2, $3)',
        [jobResult.rows[0].id, `Batch job created under batch ${batch.id}`, 'info']
      );
    }

    await client.query('COMMIT');

    const redisPublisher = redis.duplicate();
    // Notify
    for (const j of insertedJobs) {
      await redisPublisher.publish('codity_events', JSON.stringify({
        event: 'job.status_changed',
        payload: { jobId: j.id, queueId, status: j.status }
      })).catch(() => {});
    }

    return res.status(201).json({
      batchId: batch.id,
      totalJobs: batch.total_jobs,
      jobs: insertedJobs
    });
  } catch (error: any) {
    await client.query('ROLLBACK');
    console.error('Batch jobs error:', error);

    if (error.code === '23505' || (error.message && error.message.includes('Idempotency key collision'))) {
      return res.status(409).json({
        error: {
          code: 'ID_COLLISION',
          message: error.message || 'A job with this idempotency key already exists in this queue'
        }
      });
    }

    return res.status(500).json({ error: { code: 'BATCH_CREATION_FAILED', message: error.message || 'Failed to submit batch jobs' } });
  } finally {
    client.release();
  }
});

// GET /api/batches/:id - Get batch status and counts
router.get('/batches/:id', async (req: AuthenticatedRequest, res: Response) => {
  const batchId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    const result = await query(
      `SELECT b.*, q.name as queue_name 
       FROM batches b
       INNER JOIN queues q ON b.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE b.id = $1 AND p.org_id = $2`,
      [batchId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'BATCH_NOT_FOUND', message: 'Batch not found' } });
    }

    const batch = result.rows[0];

    // Fetch live job progress inside batch
    const jobsProgress = await query(
      `SELECT status, COUNT(*) FROM jobs WHERE batch_id = $1 GROUP BY status`,
      [batchId]
    );

    const counts: Record<string, number> = {};
    jobsProgress.rows.forEach(row => {
      counts[row.status] = parseInt(row.count);
    });

    return res.json({
      ...batch,
      liveCounts: counts,
    });
  } catch (error) {
    console.error('Get batch status error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to retrieve batch status' } });
  }
});

export default router;
