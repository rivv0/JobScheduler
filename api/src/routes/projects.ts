import { Router, Response } from 'express';
import crypto from 'crypto';
import { query } from 'shared';
import { authenticateToken, AuthenticatedRequest } from '../middlewares/auth.js';

const router = Router();

// Apply auth middleware to all project routes
router.use(authenticateToken as any);

// POST /api/projects - Create a new project
router.post('/', async (req: AuthenticatedRequest, res: Response) => {
  const { name } = req.body;
  const orgId = req.user?.orgId;
  const userId = req.user?.userId;

  if (!name) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Project name is required' } });
  }

  if (!orgId) {
    return res.status(400).json({ error: { code: 'ORGANIZATION_REQUIRED', message: 'User must belong to an organization' } });
  }

  try {
    // Generate programmatic api key
    const rawApiKey = `key_${crypto.randomBytes(24).toString('hex')}`;
    const apiKeyHash = crypto.createHash('sha256').update(rawApiKey).digest('hex');

    const result = await query(
      'INSERT INTO projects (org_id, name, api_key_hash, created_by) VALUES ($1, $2, $3, $4) RETURNING id, org_id, name, created_by, created_at',
      [orgId, name, apiKeyHash, userId]
    );

    const project = result.rows[0];

    return res.status(201).json({
      project,
      apiKey: rawApiKey, // Return the raw key once so the user can copy it
    });
  } catch (error: any) {
    if (error.code === '23505') { // Unique constraint violation
      return res.status(409).json({ error: { code: 'PROJECT_ALREADY_EXISTS', message: 'Project with this name already exists in your organization' } });
    }
    console.error('Create project error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to create project' } });
  }
});

// GET /api/projects - List projects (paginated)
router.get('/', async (req: AuthenticatedRequest, res: Response) => {
  const orgId = req.user?.orgId;
  const page = parseInt(req.query.page as string || '1');
  const limit = parseInt(req.query.limit as string || '10');
  const offset = (page - 1) * limit;

  if (!orgId) {
    return res.status(400).json({ error: { code: 'ORGANIZATION_REQUIRED', message: 'User must belong to an organization' } });
  }

  try {
    const countResult = await query('SELECT COUNT(*) FROM projects WHERE org_id = $1', [orgId]);
    const total = parseInt(countResult.rows[0].count);

    const projectsResult = await query(
      'SELECT id, org_id, name, created_by, created_at FROM projects WHERE org_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3',
      [orgId, limit, offset]
    );

    return res.json({
      data: projectsResult.rows,
      pagination: { total, page, limit },
    });
  } catch (error) {
    console.error('List projects error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to list projects' } });
  }
});

// GET /api/projects/:id - Get a project by ID
router.get('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const orgId = req.user?.orgId;
  const projectId = req.params.id;

  try {
    const result = await query(
      'SELECT id, org_id, name, created_by, created_at FROM projects WHERE id = $1 AND org_id = $2',
      [projectId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' } });
    }

    return res.json(result.rows[0]);
  } catch (error) {
    console.error('Get project error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to get project' } });
  }
});

// PATCH /api/projects/:id - Update a project's name
router.patch('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const orgId = req.user?.orgId;
  const projectId = req.params.id;
  const { name } = req.body;

  if (!name) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Project name is required' } });
  }

  try {
    const result = await query(
      'UPDATE projects SET name = $1 WHERE id = $2 AND org_id = $3 RETURNING id, org_id, name, created_by, created_at',
      [name, projectId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found or access denied' } });
    }

    return res.json(result.rows[0]);
  } catch (error: any) {
    if (error.code === '23505') {
      return res.status(409).json({ error: { code: 'PROJECT_ALREADY_EXISTS', message: 'Project with this name already exists in your organization' } });
    }
    console.error('Update project error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to update project' } });
  }
});

// DELETE /api/projects/:id - Delete a project
router.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  const orgId = req.user?.orgId;
  const projectId = req.params.id;

  try {
    const result = await query(
      'DELETE FROM projects WHERE id = $1 AND org_id = $2 RETURNING id',
      [projectId, orgId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found or access denied' } });
    }

    return res.json({ message: 'Project deleted successfully' });
  } catch (error) {
    console.error('Delete project error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to delete project' } });
  }
});

export default router;
