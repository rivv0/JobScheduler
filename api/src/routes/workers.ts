import { Router, Response } from 'express';
import crypto from 'crypto';
import { query, getClient, redis } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// POST /api/workers/register - Register a worker on boot
router.post('/register', async (req: any, res: Response) => {
  const { hostname, process_id, max_concurrency, id } = req.body;

  if (!hostname || !process_id) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'hostname and process_id are required' } });
  }

  // Allow client to supply ID, or generate one
  const workerId = id || crypto.randomUUID();

  try {
    const result = await query(
      `INSERT INTO workers (id, hostname, process_id, status, current_job_count, max_concurrency, registered_at, last_heartbeat_at)
       VALUES ($1, $2, $3, 'idle', 0, $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO UPDATE SET 
         hostname = EXCLUDED.hostname,
         process_id = EXCLUDED.process_id,
         status = 'idle',
         current_job_count = 0,
         last_heartbeat_at = CURRENT_TIMESTAMP
       RETURNING *`,
      [workerId, hostname, process_id, max_concurrency || 10]
    );

    const worker = result.rows[0];

    // Publish event
    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'worker.registered',
      payload: worker
    })).catch(() => {});

    return res.status(201).json(worker);
  } catch (error) {
    console.error('Register worker error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to register worker' } });
  }
});

// POST /api/workers/:id/heartbeat - Update heartbeat stats
router.post('/:id/heartbeat', async (req: any, res: Response) => {
  const workerId = req.params.id;
  const { cpu_usage, memory_usage, active_job_ids, current_job_count } = req.body;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Get current status of worker
    const workerCheck = await client.query('SELECT status FROM workers WHERE id = $1', [workerId]);
    if (workerCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: { code: 'WORKER_NOT_FOUND', message: 'Worker not found' } });
    }

    const currentStatus = workerCheck.rows[0].status;

    // Resolve worker status: if draining, keep draining. Else resolve idle/busy based on job count.
    let targetStatus = currentStatus;
    if (currentStatus !== 'draining' && currentStatus !== 'dead') {
      targetStatus = (current_job_count || 0) > 0 ? 'busy' : 'idle';
    }

    // 2. Update Worker record
    const updateResult = await client.query(
      `UPDATE workers 
       SET last_heartbeat_at = CURRENT_TIMESTAMP,
           status = $1,
           current_job_count = $2
       WHERE id = $3
       RETURNING *`,
      [targetStatus, current_job_count || 0, workerId]
    );
    const worker = updateResult.rows[0];

    // 3. Log heartbeat
    await client.query(
      `INSERT INTO worker_heartbeats (worker_id, cpu_usage, memory_usage, active_job_ids)
       VALUES ($1, $2, $3, $4)`,
      [
        workerId,
        cpu_usage !== undefined ? cpu_usage : 0.0,
        memory_usage !== undefined ? memory_usage : 0.0,
        JSON.stringify(active_job_ids || [])
      ]
    );

    await client.query('COMMIT');

    // Publish event
    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'worker.heartbeat',
      payload: worker
    })).catch(() => {});

    return res.json(worker);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Worker heartbeat error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to record worker heartbeat' } });
  } finally {
    client.release();
  }
});

// GET /api/workers - List active workers (requires auth for dashboard)
router.get('/', authenticateToken as any, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM workers 
       WHERE last_heartbeat_at >= NOW() - INTERVAL '30 seconds' 
         AND status != 'dead'
       ORDER BY hostname ASC, process_id ASC`
    );
    return res.json({ data: result.rows });
  } catch (error) {
    console.error('List workers error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list workers' } });
  }
});

// POST /api/workers/:id/drain - Set worker status to draining remotely
router.post('/:id/drain', authenticateToken as any, async (req: AuthenticatedRequest, res: Response) => {
  const workerId = req.params.id;

  try {
    const result = await query(
      `UPDATE workers 
       SET status = 'draining',
           last_heartbeat_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [workerId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'WORKER_NOT_FOUND', message: 'Worker not found' } });
    }

    const worker = result.rows[0];

    const redisPublisher = redis.duplicate();
    await redisPublisher.publish('codity_events', JSON.stringify({
      event: 'worker.heartbeat',
      payload: worker
    })).catch(() => {});

    return res.json({ message: 'Drain signal sent successfully', worker });
  } catch (error) {
    console.error('Drain worker error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to trigger worker drain' } });
  }
});

export default router;
