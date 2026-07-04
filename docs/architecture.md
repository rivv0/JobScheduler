# Architecture Blueprint: Codity Job Queue

This document outlines the component architecture, data pathways, and real-time WebSocket communication flows.

---

## 1. System Components

The system is composed of five main actors:

```mermaid
graph TD
  User([Web Dashboard]) <-->|WebSockets / REST| API[API Server]
  API <-->|Write / Read| DB[(PostgreSQL)]
  Scheduler[Scheduler Daemon] <-->|DB Promoted / Cron| DB
  Worker[Worker Daemon Pool] <-->|Claim / Execute| DB
  Worker <-->|Heartbeats / Log| API
  API <-->|Pub/Sub Event Bus| Redis[(Redis)]
  Scheduler -->|Mutex Lock| Redis
  Worker -->|Pub/Sub Status| Redis
```

---

## 2. Event-Driven Execution & Real-Time Sync

To ensure the dashboard displays active jobs instantly, the system uses a hybrid REST + Redis Pub/Sub WebSocket fan-out model:

1. **Job Status Changes**:
   - When a worker claims, starts, completes, or fails a job, it executes the database state update.
   - Upon committing the transaction, the worker publishes a message to the Redis channel `codity_events` (e.g. `{ "event": "job.status_changed", "payload": { "jobId": "..." } }`).
2. **Event Broadcast**:
   - The API Server maintains an active subscription to `codity_events` on Redis.
   - When a message is received, it is immediately pushed to all active WebSocket clients on `/ws`.
3. **Reactive UI updates**:
   - The frontend receives the event and invalidates TanStack Query caches, forcing the UI to fetch fresh records.

---

## 3. Worker Heartbeats & Health Enforcement

```mermaid
sequenceDiagram
  autonumber
  Worker->>API: POST /api/workers/register (Boots & sets status 'idle')
  loop Every 5 Seconds
    Worker->>API: POST /api/workers/:id/heartbeat (Sends CPU/memory & running job list)
  end
  Note right of API: Background Sweeper checks heartbeats every 10 seconds.
  API->>DB: Marks workers with last_heartbeat_at > 30s as 'dead'
  API->>DB: Reclaims all 'running'/'claimed' jobs belonging to dead workers back to 'queued'
  API->>Redis: Publishes status_changed event for reclaimed jobs
  Redis->>User: Pushes WebSocket update -> Dashboard refreshes
```
