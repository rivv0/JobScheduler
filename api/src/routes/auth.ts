import { Router, Response } from 'express';
import { query, getClient } from 'shared';
import { hashPassword, comparePassword, generateAccessToken, generateRefreshToken, verifyRefreshToken } from '../utils/auth.js';

const router = Router();

// Helper to generate slug
function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-');
}

// POST /api/auth/register
router.post('/register', async (req: any, res: Response) => {
  const { email, password, name, orgName, role } = req.body;

  if (!email || !password || !name) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Email, password, and name are required' } });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Check if email already exists
    const existingUser = await client.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existingUser.rows.length > 0) {
      return res.status(409).json({ error: { code: 'EMAIL_ALREADY_EXISTS', message: 'A user with this email already exists' } });
    }

    let orgId: string | null = null;

    if (orgName) {
      const slug = slugify(orgName);
      // Create Organization
      const orgResult = await client.query(
        'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
        [orgName, slug]
      );
      orgId = orgResult.rows[0].id;
    } else {
      // Create a default organization for the user if none specified
      const defaultOrgName = `${name}'s Org`;
      const slug = slugify(defaultOrgName) + '-' + Math.floor(1000 + Math.random() * 9000);
      const orgResult = await client.query(
        'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
        [defaultOrgName, slug]
      );
      orgId = orgResult.rows[0].id;
    }

    const passwordHash = await hashPassword(password);
    const userRole = role || 'admin'; // First user is usually admin

    const userResult = await client.query(
      'INSERT INTO users (email, password_hash, name, role, org_id) VALUES ($1, $2, $3, $4, $5) RETURNING id, email, name, role, org_id',
      [email, passwordHash, name, userRole, orgId]
    );

    const newUser = userResult.rows[0];

    const tokenPayload = {
      userId: newUser.id,
      email: newUser.email,
      role: newUser.role,
      orgId: newUser.org_id,
    };

    const accessToken = generateAccessToken(tokenPayload);
    const refreshToken = generateRefreshToken(tokenPayload);

    await client.query('COMMIT');

    return res.status(201).json({
      user: {
        id: newUser.id,
        email: newUser.email,
        name: newUser.name,
        role: newUser.role,
        orgId: newUser.org_id,
      },
      accessToken,
      refreshToken,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Registration error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to register user' } });
  } finally {
    client.release();
  }
});

// POST /api/auth/login
router.post('/login', async (req: any, res: Response) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Email and password are required' } });
  }

  try {
    const userResult = await query(
      'SELECT id, email, password_hash, name, role, org_id FROM users WHERE email = $1',
      [email]
    );

    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
    }

    const user = userResult.rows[0];
    const isPasswordValid = await comparePassword(password, user.password_hash);

    if (!isPasswordValid) {
      return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' } });
    }

    const tokenPayload = {
      userId: user.id,
      email: user.email,
      role: user.role,
      orgId: user.org_id,
    };

    const accessToken = generateAccessToken(tokenPayload);
    const refreshToken = generateRefreshToken(tokenPayload);

    return res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        orgId: user.org_id,
      },
      accessToken,
      refreshToken,
    });
  } catch (error) {
    console.error('Login error:', error);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to log in' } });
  }
});

// POST /api/auth/refresh
router.post('/refresh', async (req: any, res: Response) => {
  const { refreshToken } = req.body;

  if (!refreshToken) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Refresh token is required' } });
  }

  try {
    const decoded = verifyRefreshToken(refreshToken);

    // Verify user still exists in database
    const userResult = await query('SELECT id, email, role, org_id FROM users WHERE id = $1', [decoded.userId]);
    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'User no longer exists' } });
    }

    const user = userResult.rows[0];

    const tokenPayload = {
      userId: user.id,
      email: user.email,
      role: user.role,
      orgId: user.org_id,
    };

    const newAccessToken = generateAccessToken(tokenPayload);
    const newRefreshToken = generateRefreshToken(tokenPayload);

    return res.json({
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    });
  } catch (error) {
    console.error('Token refresh error:', error);
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid or expired refresh token' } });
  }
});

export default router;
