# Design Decisions: Codity Distributed Job Queue System

This document outlines the technical decisions, transaction boundaries, and correctness guarantees of the Codity Job Queue Engine.

---

## 1. PostgreSQL-as-a-Queue (vs. Kafka, RabbitMQ, or SQS)

We implemented the job queue directly in PostgreSQL to leverage transactional consistency, minimize infrastructure footprint, and support relational query audits.

* **Transactional Consistency (Transactional Outbox Pattern)**: Enqueuing jobs inside the same database transaction that updates business state guarantees atomic operations. If a business transaction rolls back, the job is never created, avoiding out-of-sync message brokers.
* **Minimal Infrastructure Footprint**: Operating the queue in Postgres removes the overhead of managing separate message brokers like SQS or Kafka in early to mid-stage environments.
* **Rich Relational Auditing**: Keeping jobs in relational tables enables the dashboard to query job logs, timelines, and execution histories using standard SQL.

---

## 2. Atomic Row-Level Claiming with `SKIP LOCKED`

The claiming loop utilizes `SELECT ... FOR UPDATE SKIP LOCKED` inside a single atomic `UPDATE` query:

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

* **Lock Isolation**: `FOR UPDATE` locks the matching row during execution to prevent concurrent workers from claiming the same job.
* **Non-Blocking Scaling**: `SKIP LOCKED` instructs Postgres to skip already locked rows rather than blocking pool connections, enabling horizontal worker scaling.

---

## 3. At-Least-Once Delivery Guarantees

We chose an at-least-once delivery model to ensure reliability. If a worker process crashes mid-job, the scheduler reclaims the task and requeues it. 

* **Idempotency Requirements**: Because at-least-once delivery can execute a task more than once if a worker crashes, the API enforces a unique database constraint on the `idempotency_key` column to prevent duplicate submissions.
* **Application Handling**: Job handlers must be written to be idempotent to handle duplicate deliveries safely.

---

## 4. Decoupled Scheduler and Worker Pool

We separated the scheduler and worker runtimes to optimize resources:
* **Workers**: Focus purely on task execution and polling queues. They run asynchronously without evaluating cron expressions.
* **Scheduler**: A single-instance cron manager (coordinated via Redis mutex locks) that parses cron schedules and promotes due triggers into the queue.

---

## 5. Indexing and Optimization Strategy

To maintain sub-millisecond query execution as tables grow:
* **Composite Index `(queue_id, status, priority, run_at)`**: Directly optimizes the skip-locked claim queries.
* **Partial Indexing on Status**: Indexing only active states (`queued`, `scheduled`) keeps index sizes small, ignoring millions of historical terminal rows.
* **Partial Unique Index on Idempotency Key**: Enforces unique keys per queue only for non-null keys.

---

## 6. Scaling to 10x Workloads

For high-throughput environments, the queue scales using:
* **Table Partitioning**: Partitioning the `jobs` table by `queue_id` hash to distribute write locking overhead.
* **Read Replicas**: Routing read-heavy dashboard analytics queries to read replicas.

---

## 7. Referential Integrity and Cascade Constraints

Foreign key constraints protect relational integrity:
* **Restricted Deletions**: Deleting an organization with active projects is restricted (`ON DELETE RESTRICT`) to prevent accidental cascade wipes.
* **Cascade Deletions**: Deleting a project automatically cascades to clean up its queues, jobs, and execution logs.
