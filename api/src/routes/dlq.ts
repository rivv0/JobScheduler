import { Router, Response } from 'express';
import { query, getClient, redis } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// Apply auth middleware to DLQ routes
router.use(authenticateToken as any);

// GET /api/dlq - List dead-lettered jobs in organization, optionally filtered by queue
router.get('/', async (req: AuthenticatedRequest, res: Response) => {
  const orgId = req.user?.orgId;
  const { queue_id, page = '1', limit = '10' } = req.query;

  const pageNum = parseInt(page as string);
  const limitNum = parseInt(limit as string);
  const offset = (pageNum - 1) * limitNum;

  try {
    const conditions: string[] = ['p.org_id = $1'];
    const values: any[] = [orgId];
    let idx = 2;

    if (queue_id) {
      conditions.push(`dlq.queue_id = $${idx++}`);
      values.push(queue_id);
    }

    const whereClause = conditions.join(' AND ');

    // Count total DLQ items
    const countResult = await query(
      `SELECT COUNT(*) 
       FROM dead_letter_queue dlq
       INNER JOIN queues q ON dlq.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE ${whereClause}`,
      values
    );
    const total = parseInt(countResult.rows[0].count);

    // Fetch details
    const selectValues = [...values, limitNum, offset];
    const limitIdx = selectValues.length - 1;
    const offsetIdx = selectValues.length;

    const result = await query(
      `SELECT dlq.*, q.name as queue_name, j.type as job_type, u.name as resolved_by_name
       FROM dead_letter_queue dlq
       INNER JOIN queues q ON dlq.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       INNER JOIN jobs j ON dlq.original_job_id = j.id
       LEFT JOIN users u ON dlq.resolved_by = u.id
       WHERE ${whereClause}
       ORDER BY dlq.moved_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      values.concat([limitNum, offset])
    );

    return res.json({
      data: result.rows,
      pagination: { total, page: pageNum, limit: limitNum }
    });
  } catch (error) {
    console.error('List DLQ error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list dead letter queue' } });
  }
});

// POST /api/dlq/:id/requeue - Requeue a dead-lettered job
router.post('/:id/requeue', async (req: AuthenticatedRequest, res: Response) => {
  const dlqId = req.params.id;
  const orgId = req.user?.orgId;
  const userId = req.user?.userId;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Verify ownership and get DLQ item details
    const dlqCheck = await client.query(
      `SELECT dlq.* FROM dead_letter_queue dlq
       INNER JOIN queues q ON dlq.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE dlq.id = $1 AND p.org_id = $2`,
      [dlqId, orgId]
    );

    if (dlqCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'DLQ_ITEM_NOT_FOUND', message: 'Dead letter item not found or access denied' } });
    }

    const dlqItem = dlqCheck.rows[0];

    if (dlqItem.resolved) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: { code: 'ALREADY_RESOLVED', message: 'This dead letter item is already resolved' } });
    }

    // 2. Fetch the original job
    const jobQuery = await client.query(
      'SELECT * FROM jobs WHERE id = $1',
      [dlqItem.original_job_id]
    );
    if (jobQuery.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'JOB_NOT_FOUND', message: 'Original job record not found' } });
    }
    const origJob = jobQuery.rows[0];

    // 3. Mark DLQ item as resolved
    await client.query(
      `UPDATE dead_letter_queue 
       SET resolved = true, 
           resolved_by = $1, 
           moved_at = CURRENT_TIMESTAMP
       WHERE id = $2`,
      [userId, dlqId]
    );

    // 4. Clone and insert a NEW job record to queue it (avoiding resetting historical failure records)
    const newIdempotencyKey = origJob.idempotency_key 
      ? `${origJob.idempotency_key}-replay-${Date.now()}` 
      : null;

    const jobResult = await client.query(
      `INSERT INTO jobs (
         queue_id, type, payload, status, run_at, 
         idempotency_key, max_attempts, retry_policy_id, 
         parent_job_id, batch_id
       ) 
       VALUES ($1, $2, $3, 'queued', CURRENT_TIMESTAMP, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        origJob.queue_id,
        origJob.type,
        origJob.payload,
        newIdempotencyKey,
        origJob.max_attempts,
        origJob.retry_policy_id,
        origJob.parent_job_id,
        origJob.batch_id
      ]
    );
    const newJob = jobResult.rows[0];

    // 5. Log audit trail on both records
    await client.query(
      `INSERT INTO job_logs (job_id, message, level) 
       VALUES ($1, $2, 'info')`,
      [origJob.id, `Job replayed from Dead Letter Queue by user ${userId} as new job ${newJob.id}`]
    );

    await client.query(
      `INSERT INTO job_logs (job_id, message, level) 
       VALUES ($1, $2, 'info')`,
      [newJob.id, `Created as a replay clone of dead-lettered job ${origJob.id}`]
    );

    await client.query('COMMIT');

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'job.status_changed',
      payload: { jobId: newJob.id, queueId: newJob.queue_id, status: 'queued' }
    })).catch(() => {});

    return res.json({ message: 'Job replayed successfully', job: newJob });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Requeue DLQ error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to requeue job from DLQ' } });
  } finally {
    client.release();
  }
});

// POST /api/dlq/:id/resolve - Mark a DLQ item as resolved directly
router.post('/:id/resolve', async (req: AuthenticatedRequest, res: Response) => {
  const dlqId = req.params.id;
  const orgId = req.user?.orgId;
  const userId = req.user?.userId;

  try {
    // 1. Verify ownership and update
    const result = await query(
      `UPDATE dead_letter_queue dlq
       SET resolved = true,
           resolved_by = $1
       FROM queues q, projects p
       WHERE dlq.queue_id = q.id 
         AND q.project_id = p.id
         AND dlq.id = $2 
         AND p.org_id = $3
         AND dlq.resolved = false
       RETURNING dlq.*`,
      [userId, dlqId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'DLQ_ITEM_NOT_FOUND', message: 'Dead letter item not found, access denied, or already resolved' } });
    }

    const dlqItem = result.rows[0];

    // Log the resolution on the job
    await query(
      `INSERT INTO job_logs (job_id, message, level) 
       VALUES ($1, $2, 'warn')`,
      [dlqItem.original_job_id, `Dead letter job resolved without retry by user ${userId}`]
    );

    return res.json({ message: 'Dead letter item marked as resolved', data: dlqItem });
  } catch (error) {
    console.error('Resolve DLQ error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to resolve DLQ item' } });
  }
});

export default router;
