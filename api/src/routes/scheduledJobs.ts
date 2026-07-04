import { Router, Response } from 'express';
import { Cron } from 'croner';
import { query } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// Apply auth middleware
router.use(authenticateToken as any);

// POST /api/queues/:id/scheduled-jobs - Define a new recurring cron job
router.post('/queues/:id/scheduled-jobs', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;
  const { job_type, payload_template, cron_expression, timezone } = req.body;

  if (!job_type || !cron_expression) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'job_type and cron_expression are required' } });
  }

  try {
    // 1. Verify queue ownership
    const queueCheck = await query(
      `SELECT q.id FROM queues q
       INNER JOIN projects p ON q.project_id = p.id
       WHERE q.id = $1 AND p.org_id = $2`,
      [queueId, orgId]
    );

    if (queueCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found or access denied' } });
    }

    // 2. Validate cron expression and calculate next run time
    const tz = timezone || 'UTC';
    let nextRun: Date;
    try {
      const cron = new Cron(cron_expression, { timezone: tz });
      const computedNextRun = cron.nextRun();
      if (!computedNextRun) {
        throw new Error('Cron expression will never execute (has no next occurrence)');
      }
      nextRun = computedNextRun;
    } catch (err: any) {
      return res.status(400).json({ error: { code: 'INVALID_CRON', message: `Invalid cron expression or timezone: ${err.message}` } });
    }

    // 3. Create scheduled job configuration
    const result = await query(
      `INSERT INTO scheduled_jobs (queue_id, job_type, payload_template, cron_expression, timezone, next_run_at, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, true)
       RETURNING *`,
      [
        queueId,
        job_type,
        payload_template !== undefined ? payload_template : {},
        cron_expression,
        tz,
        nextRun
      ]
    );

    return res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error('Create scheduled job error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to define recurring job' } });
  }
});

// GET /api/queues/:id/scheduled-jobs - Get all recurring jobs for a queue
router.get('/queues/:id/scheduled-jobs', async (req: AuthenticatedRequest, res: Response) => {
  const queueId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    // Verify ownership
    const queueCheck = await query(
      `SELECT q.id FROM queues q
       INNER JOIN projects p ON q.project_id = p.id
       WHERE q.id = $1 AND p.org_id = $2`,
      [queueId, orgId]
    );

    if (queueCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'QUEUE_NOT_FOUND', message: 'Queue not found or access denied' } });
    }

    const result = await query(
      `SELECT * FROM scheduled_jobs 
       WHERE queue_id = $1 
       ORDER BY created_at DESC`,
      [queueId]
    );

    return res.json({ data: result.rows });
  } catch (error) {
    console.error('List scheduled jobs error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list recurring jobs' } });
  }
});

// PATCH /api/scheduled-jobs/:id - Edit recurring schedule configuration or pause it
router.patch('/scheduled-jobs/:id', async (req: AuthenticatedRequest, res: Response) => {
  const scheduledJobId = req.params.id;
  const orgId = req.user?.orgId;
  const { cron_expression, timezone, payload_template, job_type, is_active } = req.body;

  try {
    // 1. Verify ownership
    const ownershipCheck = await query(
      `SELECT sj.* FROM scheduled_jobs sj
       INNER JOIN queues q ON sj.queue_id = q.id
       INNER JOIN projects p ON q.project_id = p.id
       WHERE sj.id = $1 AND p.org_id = $2`,
      [scheduledJobId, orgId]
    );

    if (ownershipCheck.rows.length === 0) {
      return res.status(404).json({ error: { code: 'SCHEDULED_JOB_NOT_FOUND', message: 'Recurring job configuration not found' } });
    }

    const currentConf = ownershipCheck.rows[0];

    // Determine final cron & timezone
    const finalCron = cron_expression !== undefined ? cron_expression : currentConf.cron_expression;
    const finalTz = timezone !== undefined ? timezone : currentConf.timezone;
    const finalIsActive = is_active !== undefined ? is_active : currentConf.is_active;

    // 2. Validate and compute next_run_at if fields changed
    let nextRun = currentConf.next_run_at;
    if (cron_expression !== undefined || timezone !== undefined || is_active === true) {
      if (finalIsActive) {
        try {
          const cron = new Cron(finalCron, { timezone: finalTz });
          const computedNextRun = cron.nextRun();
          if (!computedNextRun) {
            throw new Error('Cron expression has no next occurrence');
          }
          nextRun = computedNextRun;
        } catch (err: any) {
          return res.status(400).json({ error: { code: 'INVALID_CRON', message: `Invalid cron expression or timezone: ${err.message}` } });
        }
      }
    }

    // 3. Update configuration
    const updateFields: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (cron_expression !== undefined) {
      updateFields.push(`cron_expression = $${idx++}`);
      values.push(cron_expression);
    }
    if (timezone !== undefined) {
      updateFields.push(`timezone = $${idx++}`);
      values.push(timezone);
    }
    if (payload_template !== undefined) {
      updateFields.push(`payload_template = $${idx++}`);
      values.push(payload_template);
    }
    if (job_type !== undefined) {
      updateFields.push(`job_type = $${idx++}`);
      values.push(job_type);
    }
    if (is_active !== undefined) {
      updateFields.push(`is_active = $${idx++}`);
      values.push(is_active);
    }
    
    // Always update next_run_at computed above
    updateFields.push(`next_run_at = $${idx++}`);
    values.push(nextRun);

    values.push(scheduledJobId);
    const updateQuery = `UPDATE scheduled_jobs SET ${updateFields.join(', ')} WHERE id = $${idx} RETURNING *`;
    
    const result = await query(updateQuery, values);

    return res.json(result.rows[0]);
  } catch (error) {
    console.error('Update scheduled job error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to update recurring job' } });
  }
});

// DELETE /api/scheduled-jobs/:id - Delete a recurring job configuration
router.delete('/scheduled-jobs/:id', async (req: AuthenticatedRequest, res: Response) => {
  const scheduledJobId = req.params.id;
  const orgId = req.user?.orgId;

  try {
    const result = await query(
      `DELETE FROM scheduled_jobs sj
       USING queues q, projects p
       WHERE sj.queue_id = q.id 
         AND q.project_id = p.id
         AND sj.id = $1 
         AND p.org_id = $2
       RETURNING sj.id`,
      [scheduledJobId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'SCHEDULED_JOB_NOT_FOUND', message: 'Recurring job configuration not found' } });
    }

    return res.json({ message: 'Recurring job definition deleted successfully' });
  } catch (error) {
    console.error('Delete scheduled job error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to delete recurring job' } });
  }
});

export default router;
