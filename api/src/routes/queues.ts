import { Router, Response } from 'express';
import { query, getClient, redis } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// Apply auth middleware to all queue routes
router.use(authenticateToken as any);

// POST /api/projects/:projectId/queues - Create a new queue
router.post('/projects/:projectId/queues', async (req: AuthenticatedRequest, res: Response) => {
  const { projectId } = req.params;
  const orgId = req.user?.orgId;
  const { name, priority, max_concurrency, rate_limit_per_second, retry_policy } = req.body;

  if (!name) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Queue name is required' } });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify project exists in the user's organization
    const projectCheck = await client.query(
      'SELECT id FROM projects WHERE id = $1 AND org_id = $2',
      [projectId, orgId]
    );

    if (projectCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } });
    }

    // 2. Insert Queue (initially without default_retry_policy_id)
    const queueResult = await client.query(
      `INSERT INTO queues (project_id, name, priority, max_concurrency, rate_limit_per_second) 
       VALUES ($1, $2, $3, $4, $5) 
       RETURNING *`,
      [
        projectId,
        name,
        priority !== undefined ? priority : 0,
        max_concurrency !== undefined ? max_concurrency : 5,
        rate_limit_per_second !== undefined ? rate_limit_per_second : null
      ]
    );
    const queue = queueResult.rows[0];

    // 3. Create Default Retry Policy
    const policyInput = retry_policy || {
      strategy: 'exponential',
      max_attempts: 3,
      base_delay_ms: 1000,
      max_delay_ms: 10000,
      backoff_multiplier: 2.0
    };

    const policyResult = await client.query(
      `INSERT INTO retry_policies (queue_id, strategy, max_attempts, base_delay_ms, max_delay_ms, backoff_multiplier)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        queue.id,
        policyInput.strategy,
        policyInput.max_attempts,
        policyInput.base_delay_ms,
        policyInput.max_delay_ms,
        policyInput.backoff_multiplier
      ]
    );
    const policy = policyResult.rows[0];

    // 4. Associate Retry Policy back to the Queue
    const updatedQueueResult = await client.query(
      'UPDATE queues SET default_retry_policy_id = $1 WHERE id = $2 RETURNING *',
      [policy.id, queue.id]
    );
    const updatedQueue = updatedQueueResult.rows[0];

    await client.query('COMMIT');

    return res.status(201).json({
      ...updatedQueue,
      default_retry_policy: policy
    });
  } catch (error: any) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      return res.status(409).json({ error: { code: 'QUEUE_ALREADY_EXISTS', message: 'Queue with this name already exists in this project' } });
    }
    console.error('Create queue error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create queue' } });
  } finally {
    client.release();
  }
});

// GET /api/projects/:projectId/queues - List all queues for a project
router.get('/projects/:projectId/queues', async (req: AuthenticatedRequest, res: Response) => {
  const { projectId } = req.params;
  const orgId = req.user?.orgId;

  try {
    // Verify project exists in the user's organization
    const projectCheck = await query(
      'SELECT id FROM projects WHERE id = $1 AND org_id = $2',
      [projectId, orgId]
    );

    if (projectCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } });
    }

    const queuesResult = await query(
      `SELECT q.*, 
              rp.strategy as policy_strategy, 
              rp.max_attempts as policy_max_attempts, 
              rp.base_delay_ms as policy_base_delay_ms, 
              rp.max_delay_ms as policy_max_delay_ms, 
              rp.backoff_multiplier as policy_backoff_multiplier
       FROM queues q
       LEFT JOIN retry_policies rp ON q.default_retry_policy_id = rp.id
       WHERE q.project_id = $1
       ORDER BY q.created_at ASC`,
      [projectId]
    );

    const data = queuesResult.rows.map(row => {
      const {
        policy_strategy,
        policy_max_attempts,
        policy_base_delay_ms,
        policy_max_delay_ms,
        policy_backoff_multiplier,
        ...queueData
      } = row;

      return {
        ...queueData,
        default_retry_policy: policy_strategy ? {
          id: row.default_retry_policy_id,
          strategy: policy_strategy,
          max_attempts: policy_max_attempts,
          base_delay_ms: policy_base_delay_ms,
          max_delay_ms: policy_max_delay_ms,
          backoff_multiplier: policy_backoff_multiplier
        } : null
      };
    });

    return res.json({ data });
  } catch (error) {
    console.error('List queues error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list queues' } });
  }
});

// GET /api/queues/:id - Get queue details by ID
router.get('/queues/:id', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    const result = await query(
      `SELECT q.*, p.org_id,
              rp.strategy as policy_strategy, 
              rp.max_attempts as policy_max_attempts, 
              rp.base_delay_ms as policy_base_delay_ms, 
              rp.max_delay_ms as policy_max_delay_ms, 
              rp.backoff_multiplier as policy_backoff_multiplier
       FROM queues q
       INNER JOIN projects p ON q.project_id = p.id
       LEFT JOIN retry_policies rp ON q.default_retry_policy_id = rp.id
       WHERE q.id = $1 AND p.org_id = $2`,
      [queueId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found' } });
    }

    const row = result.rows[0];
    const {
      org_id,
      policy_strategy,
      policy_max_attempts,
      policy_base_delay_ms,
      policy_max_delay_ms,
      policy_backoff_multiplier,
      ...queueData
    } = row;

    return res.json({
      ...queueData,
      default_retry_policy: policy_strategy ? {
        id: row.default_retry_policy_id,
        strategy: policy_strategy,
        max_attempts: policy_max_attempts,
        base_delay_ms: policy_base_delay_ms,
        max_delay_ms: policy_max_delay_ms,
        backoff_multiplier: policy_backoff_multiplier
      } : null
    });
  } catch (error) {
    console.error('Get queue error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to get queue' } });
  }
});

// PATCH /api/queues/:id - Update queue config & default retry policy
router.patch('/queues/:id', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;
  const { priority, max_concurrency, rate_limit_per_second, retry_policy } = req.body;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify queue ownership
    const ownershipCheck = await client.query(
      'SELECT q.id, q.default_retry_policy_id FROM queues q INNER JOIN projects p ON q.project_id = p.id WHERE q.id = $1 AND p.org_id = $2',
      [queueId, orgId]
    );

    if (ownershipCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found' } });
    }

    const dbQueue = ownershipCheck.rows[0];

    // 2. Update Queue Attributes
    const updateFields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (priority !== undefined) {
      updateFields.push(`priority = $${idx++}`);
      values.push(priority);
    }
    if (max_concurrency !== undefined) {
      updateFields.push(`max_concurrency = $${idx++}`);
      values.push(max_concurrency);
    }
    if (rate_limit_per_second !== undefined) {
      updateFields.push(`rate_limit_per_second = $${idx++}`);
      values.push(rate_limit_per_second);
    }

    let updatedQueue = dbQueue;
    if (updateFields.length > 0) {
      values.push(queueId);
      const updateQuery = `UPDATE queues SET ${updateFields.join(', ')} WHERE id = $${idx} RETURNING *`;
      const queueResult = await client.query(updateQuery, values);
      updatedQueue = queueResult.rows[0];
    }

    // 3. Update Retry Policy if requested
    let policy = null;
    if (retry_policy && dbQueue.default_retry_policy_id) {
      const { strategy, max_attempts, base_delay_ms, max_delay_ms, backoff_multiplier } = retry_policy;
      
      const policyFields: string[] = [];
      const policyValues: any[] = [];
      let pIdx = 1;

      if (strategy !== undefined) {
        policyFields.push(`strategy = $${pIdx++}`);
        policyValues.push(strategy);
      }
      if (max_attempts !== undefined) {
        policyFields.push(`max_attempts = $${pIdx++}`);
        policyValues.push(max_attempts);
      }
      if (base_delay_ms !== undefined) {
        policyFields.push(`base_delay_ms = $${pIdx++}`);
        policyValues.push(base_delay_ms);
      }
      if (max_delay_ms !== undefined) {
        policyFields.push(`max_delay_ms = $${pIdx++}`);
        policyValues.push(max_delay_ms);
      }
      if (backoff_multiplier !== undefined) {
        policyFields.push(`backoff_multiplier = $${pIdx++}`);
        policyValues.push(backoff_multiplier);
      }

      if (policyFields.length > 0) {
        policyValues.push(dbQueue.default_retry_policy_id);
        const policyQuery = `UPDATE retry_policies SET ${policyFields.join(', ')} WHERE id = $${pIdx} RETURNING *`;
        const policyResult = await client.query(policyQuery, policyValues);
        policy = policyResult.rows[0];
      }
    } else if (dbQueue.default_retry_policy_id) {
      const policyResult = await client.query('SELECT * FROM retry_policies WHERE id = $1', [dbQueue.default_retry_policy_id]);
      policy = policyResult.rows[0];
    }

    await client.query('COMMIT');

    // Notify of config change via Redis Pub/Sub
    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'queue.config_updated',
      payload: { queueId, priority, max_concurrency, rate_limit_per_second }
    })).catch(() => {});

    return res.json({
      ...updatedQueue,
      default_retry_policy: policy
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Update queue error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to update queue' } });
  } finally {
    client.release();
  }
});

// POST /api/queues/:id/pause - Pause execution of jobs in queue
router.post('/queues/:id/pause', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    const result = await query(
      `UPDATE queues q
       SET is_paused = true
       FROM projects p
       WHERE q.project_id = p.id AND q.id = $1 AND p.org_id = $2
       RETURNING q.id, q.is_paused`,
      [queueId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found or access denied' } });
    }

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'queue.status_updated',
      payload: { queueId, is_paused: true }
    })).catch(() => {});

    return res.json({ message: 'Queue paused successfully', queue: result.rows[0] });
  } catch (error) {
    console.error('Pause queue error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to pause queue' } });
  }
});

// POST /api/queues/:id/resume - Resume execution of jobs in queue
router.post('/queues/:id/resume', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    const result = await query(
      `UPDATE queues q
       SET is_paused = false
       FROM projects p
       WHERE q.project_id = p.id AND q.id = $1 AND p.org_id = $2
       RETURNING q.id, q.is_paused`,
      [queueId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found or access denied' } });
    }

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'queue.status_updated',
      payload: { queueId, is_paused: false }
    })).catch(() => {});

    return res.json({ message: 'Queue resumed successfully', queue: result.rows[0] });
  } catch (error) {
    console.error('Resume queue error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to resume queue' } });
  }
});

// GET /api/queues/:id/stats - Get real-time stats for the queue
router.get('/queues/:id/stats', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    // 1. Verify queue ownership
    const ownershipCheck = await query(
      'SELECT q.id FROM queues q INNER JOIN projects p ON q.project_id = p.id WHERE q.id = $1 AND p.org_id = $2',
      [queueId, orgId]
    );

    if (ownershipCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found or access denied' } });
    }

    // 2. Fetch current counts by status
    const statusCounts = await query(
      'SELECT status, COUNT(*) FROM jobs WHERE queue_id = $1 GROUP BY status',
      [queueId]
    );

    const counts: Record<string, number> = {
      queued: 0,
      scheduled: 0,
      claimed: 0,
      running: 0,
      completed: 0,
      failed: 0,
      dead_letter: 0,
      cancelled: 0,
    };
    
    statusCounts.rows.forEach(row => {
      counts[row.status] = parseInt(row.count);
    });

    // 3. Throughput: Successful jobs completed in the last 10 minutes
    const throughputResult = await query(
      `SELECT COUNT(*) FROM job_executions je
       INNER JOIN jobs j ON je.job_id = j.id
       WHERE j.queue_id = $1 
         AND je.finished_at >= NOW() - INTERVAL '10 minutes' 
         AND je.status = 'success'`,
      [queueId]
    );
    const throughputPerMin = parseFloat((parseInt(throughputResult.rows[0].count) / 10).toFixed(2));

    // 4. Avg duration & Failure rate in the last 24 hours
    const durationResult = await query(
      `SELECT 
         ROUND(AVG(duration_ms)) as avg_duration,
         COUNT(*) as total_runs,
         COUNT(*) FILTER (WHERE je.status = 'failure') as failed_runs
       FROM job_executions je
       INNER JOIN jobs j ON je.job_id = j.id
       WHERE j.queue_id = $1 
         AND je.finished_at >= NOW() - INTERVAL '24 hours'`,
      [queueId]
    );

    const avgDurationMs = durationResult.rows[0].avg_duration ? parseInt(durationResult.rows[0].avg_duration) : 0;
    const totalRuns = parseInt(durationResult.rows[0].total_runs || '0');
    const failedRuns = parseInt(durationResult.rows[0].failed_runs || '0');
    const failureRate = totalRuns > 0 ? parseFloat(((failedRuns / totalRuns) * 100).toFixed(2)) : 0.0;

    return res.json({
      queueId,
      depths: counts,
      throughputPerMin,
      avgDurationMs,
      failureRate,
      activeJobs: counts.running + counts.claimed,
      queuedJobs: counts.queued,
    });
  } catch (error) {
    console.error('Queue stats error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch queue statistics' } });
  }
});

export default router;
