import express from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import dotenv from 'dotenv';
import { initializeDatabase, redis, getClient } from 'shared';

import authRouter from './routes/auth.js';
import projectsRouter from './routes/projects.js';
import queuesRouter from './routes/queues.js';
import jobsRouter from './routes/jobs.js';
import workersRouter from './routes/workers.js';
import scheduledJobsRouter from './routes/scheduledJobs.js';
import dlqRouter from './routes/dlq.js';

dotenv.config();

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

const PORT = process.env.PORT || 5001;

app.use(cors());
app.use(express.json());

// Routes
app.use('/api/auth', authRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/workers', workersRouter);
app.use('/api/dlq', dlqRouter);
app.use('/api', queuesRouter);
app.use('/api', jobsRouter);
app.use('/api', scheduledJobsRouter);

// Basic health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date() });
});

// WebSocket connection handling
const clients = new Set<WebSocket>();

wss.on('connection', (ws: WebSocket) => {
  clients.add(ws);
  console.log(`WebSocket client connected. Total clients: ${clients.size}`);

  ws.on('close', () => {
    clients.delete(ws);
    console.log(`WebSocket client disconnected. Total clients: ${clients.size}`);
  });

  ws.on('error', (err) => {
    console.error('WebSocket client error:', err);
  });
});

// Upgrade HTTP connection to WebSocket on /ws path
server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url || '', `http://${request.headers.host}`).pathname;

  if (pathname === '/ws') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

// Broadcast helper for WS clients
export function broadcast(event: string, payload: any) {
  const message = JSON.stringify({ event, payload });
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

// Set up Redis Pub/Sub subscriber for WebSocket fan-out
const redisSubscriber = redis.duplicate();

async function setupPubSub() {
  await redisSubscriber.connect().catch((err) => {
    // If already connected or duplicate connects automatically, ignore
  });
  
  await redisSubscriber.subscribe('codity_events');
  console.log('Subscribed to Redis pub/sub channel: codity_events');

  redisSubscriber.on('message', (channel, message) => {
    if (channel === 'codity_events') {
      try {
        const data = JSON.parse(message);
        broadcast(data.event, data.payload);
      } catch (err) {
        console.error('Failed to parse Redis pub/sub message:', err);
      }
    }
  });
}

async function runSweeper() {
  try {
    const client = await getClient();
    try {
      await client.query('BEGIN');
      
      // Mark stale workers as dead (no heartbeat in 30 seconds)
      const deadWorkersRes = await client.query(`
        UPDATE workers
        SET status = 'dead'
        WHERE status != 'dead'
          AND last_heartbeat_at < NOW() - INTERVAL '30 seconds'
        RETURNING id
      `);
      
      if (deadWorkersRes.rows.length > 0) {
        const deadIds = deadWorkersRes.rows.map(r => r.id);
        console.log(`[Sweeper] Marked ${deadIds.length} stale workers as dead:`, deadIds);
        
        // Reclaim jobs assigned to those dead workers
        const reclaimedJobsRes = await client.query(`
          UPDATE jobs
          SET status = 'queued',
              claimed_by = NULL,
              claimed_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE status IN ('claimed', 'running')
            AND claimed_by = ANY($1)
          RETURNING id, queue_id
        `, [deadIds]);
        
        if (reclaimedJobsRes.rows.length > 0) {
          console.log(`[Sweeper] Reclaimed ${reclaimedJobsRes.rows.length} stuck jobs:`, reclaimedJobsRes.rows.map(r => r.id));
          
          // Publish state changes to dashboard
          const redisPublisher = redis.duplicate();
          for (const job of reclaimedJobsRes.rows) {
            await redisPublisher.publish('codity_events', JSON.stringify({
              event: 'job.status_changed',
              payload: { jobId: job.id, queueId: job.queue_id, status: 'queued' }
            })).catch(() => {});
          }
        }
      }
      
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('[Sweeper] Error in sweeper transaction:', err);
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[Sweeper] Failed to acquire client:', err);
  }
}

// Start Server
async function start() {
  try {
    // Initialize DB tables
    await initializeDatabase();

    // Setup Redis Pub/Sub
    await setupPubSub().catch(err => {
      console.error('Redis subscription failed (may be using shared connection):', err);
    });

    // Start background sweeper every 10 seconds
    setInterval(runSweeper, 10000);

    server.listen(PORT, () => {
      console.log(`API Server listening on port ${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start API Server:', error);
    process.exit(1);
  }
}

start();
