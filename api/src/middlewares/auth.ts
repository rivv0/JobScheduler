import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { query } from 'shared';
import { verifyAccessToken, TokenPayload } from '../utils/auth.js';

export interface AuthenticatedRequest extends Request {
  user?: TokenPayload;
}

export async function authenticateToken(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  console.log(`[Auth Middleware Debug] ${req.method} ${req.originalUrl} | x-api-key: ${req.headers['x-api-key'] || 'none'} | auth: ${req.headers['authorization'] || 'none'}`);
  const apiKeyHeader = req.headers['x-api-key'] as string;

  // 1. Check if Programmatic API Key authentication is used
  if (apiKeyHeader) {
    try {
      const apiKeyHash = crypto.createHash('sha256').update(apiKeyHeader).digest('hex');
      const projectRes = await query(
        'SELECT id, org_id FROM projects WHERE api_key_hash = $1',
        [apiKeyHash]
      );
      
      if (projectRes.rows.length === 0) {
        return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid or unrecognized API Key' } });
      }

      // Populate user payload scope for downstream handlers
      req.user = {
        userId: '',
        email: 'api-key-auth@codity.local',
        role: 'member',
        orgId: projectRes.rows[0].org_id
      };
      
      return next();
    } catch (err) {
      console.error('API key auth error:', err);
      return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Authentication failure' } });
    }
  }

  // 2. Fallback to standard JWT Access Token check
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Authentication token or x-api-key header required' } });
  }

  try {
    const decoded = verifyAccessToken(token);
    req.user = decoded;
    next();
  } catch (err: any) {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Invalid or expired access token' } });
  }
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Admin role required' } });
  }
  next();
}
