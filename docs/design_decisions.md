# Design Decisions: Codity Distributed Job Queue System

This document outlines the technical decisions, transaction boundaries, and correctness guarantees of the Codity Job Queue Engine.

---

## 1. Why PostgreSQL-as-a-Queue (vs. Kafka, RabbitMQ, or SQS)

Many systems rely on dedicated message brokers. However, building the queue inside PostgreSQL provides unique advantages for this system:

* **Transactional Consistency (Transactional Outbox Pattern)**: We can enqueue jobs in the same database transaction that updates business state. For example, when a user registers, we can create the user record and enqueue a `send_welcome_email` job *together*. If the transaction rolls back, the job is never created. With SQS/Kafka, you risk a partial failure where the business state is saved but the event is never enqueued (or vice versa).
* **Zero Additional Infrastructure**: For early to mid-stage applications, introducing Kafka or SQS increases operational complexity, deployment overhead, and cost. Leveraging Postgres keeps the stack simple.
* **Rich Querying & Auditing**: Relational storage allows us to easily search execution logs, failure traces, and timeline metadata using standard SQL queries, rather than streaming logs into external indexers.

---

## 2. Atomic Row-Level Claiming via `SKIP LOCKED`

The core claiming transaction uses `SELECT ... FOR UPDATE SKIP LOCKED` inside a subquery to guarantee safe concurrent claims:
```sql
UPDATE jobs 
SET status = 'claimed', 
    claimed_by = $1, 
    claimed_at = CURRENT_TIMESTAMP,
    updated_at = CURRENT_TIMESTAMP 
WHERE id = (
  SELECT id FROM jobs 
  WHERE queue_id = $2 
    AND status = 'queued' 
    AND run_at <= NOW() 
  ORDER BY priority DESC, run_at ASC 
  LIMIT 1 
  FOR UPDATE SKIP LOCKED
) 
RETURNING *
```
* **`FOR UPDATE`**: Locks the selected row so no other worker process can claim it concurrently.
* **`SKIP LOCKED`**: If a job row is already locked by a worker transaction, instead of blocking (which would serialize claims and waste database pool connections), concurrent queries skip it and proceed to the next available job matching the priority ordering.
* **Single statement atomicity**: Running this as an update with a nested subquery lets Postgres process the lock evaluation, claim transition, and worker assignment in a single internal atomic operation.

---

## 3. Data-Layer Concurrency Enforcement

Concurrency limits per queue must be strictly enforced at the database level to prevent race conditions. Checking capacity in application memory breaks down as soon as multiple worker processes or containers are running.

### Atomic Concurrency Allocation:
We introduce a `running_count` column on the `queues` table. When claiming a job, the worker executes:
```sql
UPDATE queues 
SET running_count = running_count + 1 
WHERE id = $1 AND running_count < max_concurrency 
RETURNING max_concurrency
```
1. Postgres evaluates this condition atomically using row-level locking on the queue.
2. If `running_count >= max_concurrency`, the update affects `0` rows. The worker immediately rolls back the transaction and skips the queue.
3. If successful (returns `1` row), the worker proceeds to claim a job using `SKIP LOCKED`.
4. If no job is ready, the worker decrements `running_count` and commits.
5. On job completion/failure, the worker decrements `running_count` atomically:
   ```sql
   UPDATE queues SET running_count = GREATEST(0, running_count - 1) WHERE id = $1
   ```

This prevents any concurrent over-claiming races across dozens of horizontal worker instances.

---

## 4. Worker Heartbeats & Active Reaping

We guarantee at-least-once delivery by actively monitoring worker heartbeats and reclaiming jobs from dead workers.

* **Heartbeat Loop**: Running workers ping the API every 5 seconds, updating their `last_heartbeat_at` timestamp. Workers in a graceful draining state continue pinging with status `'draining'` to protect their active tasks.
* **Active Reaper Thread**: The scheduler daemon runs a reaper check every tick. It identifies any workers that have failed to report a heartbeat in the last 15 seconds:
  ```sql
  SELECT id FROM workers 
  WHERE status IN ('idle', 'busy', 'draining') 
    AND last_heartbeat_at < NOW() - INTERVAL '15 seconds'
  ```
* **Job Reclamation**: For every job held by a reaped worker:
  1. Increment the job's `attempt_count`.
  2. If `attempt_count < max_attempts`, reset status to `'queued'` and calculate next `run_at` using its retry backoff strategy.
  3. If `attempt_count >= max_attempts`, move the job to the Dead Letter Queue.
  4. Atomically decrement the queue's `running_count` to free up the concurrency capacity slot.
  5. Mark the worker status as `'dead'`.

---

## 5. Non-Destructive Dead Letter Queue (DLQ) Replays

To maintain audit integrity, replaying a dead-lettered job must not quietly overwrite historical failure details. 

* **Failure Trail Retention**: When a job enters `'dead_letter'`, it is logged in the `dead_letter_queue` table along with its final attempt counts, execution timeline, and error stacks.
* **Replay Action (Job Cloning)**: Replaying a DLQ item resolves the DLQ record and **clones** the original job details into a **new** job record with status `'queued'`, resetting its `attempt_count` to 0. This preserves the original failed job row and its execution log history intact, leaving a clean audit trail.
* **Replay Idempotency Keys**: To prevent unique index collisions on replay inserts, the replayed job's key is suffixed: `${orig_key}-replay-${timestamp}`.

---

## 6. Timezone-Aware Scheduler Lock

The scheduler daemon promotes cron definitions into the `jobs` queue.
* To prevent duplicate promotion fires if multiple scheduler replicas are running, the cron scheduler selects scheduled tasks utilizing:
  ```sql
  SELECT * FROM scheduled_jobs 
  WHERE is_active = true AND next_run_at <= NOW()
  FOR UPDATE SKIP LOCKED
  ```
* This ensures that exactly one scheduler instance locks and promotes a due cron job, updates its `next_run_at` based on its defined timezone, and immediately releases the lock, letting other schedulers handle other cron entries concurrently.

---

## 7. Referential Integrity & Cascade Constraints

Cascades are designed deliberately per database relationship:
* **Restricted Deletes**: Deleting an organization is **restricted** (`ON DELETE RESTRICT`) if it has active projects. This prevents accidental massive cascades from wiping out organizational catalogs.
* **Clean Cascades**: Deleting a project correctly cascades down to remove its queues, jobs, and execution logs (`ON DELETE CASCADE`), ensuring the system leaves no orphaned rows.
* **Indexes**: Composite index `(queue_id, status, priority, run_at)` makes skip-locked claims extremely fast. Partial unique index `(idempotency_key, queue_id) WHERE idempotency_key IS NOT NULL` enforces key uniqueness at the database layer.
