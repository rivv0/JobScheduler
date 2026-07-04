# Codity: Distributed DB-Backed Job Queue System

Codity is a production-ready, distributed, database-backed job queue system built on Node.js, TypeScript, PostgreSQL, and Redis. It enforces transactional safety, at-least-once delivery, retry strategies with backoff jitter, worker failure recovery (reaping), dead-letter auditing, cron scheduling, and a real-time dashboard.

---

## 🚀 Getting Started

The system is fully containerized. You can boot the entire stack (PostgreSQL database, Redis, API server, background workers, cron schedulers, and the React dashboard) with a single command:

```bash
docker compose up --build
```

* **Web Dashboard**: Open [http://localhost:5173](http://localhost:5173) in your browser.
* **REST API Port**: Hosted on [http://localhost:5001](http://localhost:5001).

---

## 🧪 Database Correctness & Verification Tests

To verify that the database-backed queue avoids race conditions, respects concurrency constraints, and calculates retries correctly, run our automated verification suites:

### 1. Compile Everything:
```bash
npm run build:all
```

### 2. Run the Verification Tests:

* **Concurrency Race Test (Multi-Worker Claims)**:
  Asserts that 1,000 jobs are claimed and executed exactly once across 20 concurrent worker threads with zero duplicate executions.
  ```bash
  node shared/dist/tests/concurrency.js
  ```

* **Queue Concurrency Limits (Data-Layer Enforcement)**:
  Asserts that under load, workers cannot claim more jobs than the queue's `max_concurrency` ceiling. This tests the atomic `queues.running_count` transaction locks.
  ```bash
  node shared/dist/tests/concurrency_limit.test.js
  ```

* **Idempotency Constraint Race Test**:
  Fires 10 concurrent requests to insert jobs with the same idempotency key at the exact same millisecond, asserting that exactly 1 succeeds and 9 fail with database unique index violations (`23505`).
  ```bash
  node shared/dist/tests/idempotency.test.js
  ```

* **Retry Math Unit Tests**:
  Verifies the exact expected delay sequences for Fixed, Linear, and Exponential retry strategies with jitter disabled.
  ```bash
  node shared/dist/tests/retry_math.test.js
  ```

---

## 📁 Repository Structure

* `shared/`: Contains the database schema migrations, Redis clients, shared types, and retry calculators.
* `api/`: Express HTTP REST endpoints & WebSocket server for dashboard syncing.
* `worker/`: The background daemon that polls Postgres using `SELECT ... FOR UPDATE SKIP LOCKED` and executes tasks.
* `scheduler/`: The cron recurring job promoter and worker heartbeat reaper process.
* `frontend/`: Single Page Application (SPA) dashboard built using React, TanStack Query, Recharts, and Vanilla CSS.
* `docs/`: In-depth architecture blueprints and design rationale.
