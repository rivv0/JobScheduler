-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Enum Types
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'user_role') THEN
    CREATE TYPE user_role AS ENUM ('admin', 'member');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'retry_strategy') THEN
    CREATE TYPE retry_strategy AS ENUM ('fixed', 'linear', 'exponential');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'job_status') THEN
    CREATE TYPE job_status AS ENUM ('queued', 'scheduled', 'claimed', 'running', 'completed', 'failed', 'dead_letter', 'cancelled');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'execution_status') THEN
    CREATE TYPE execution_status AS ENUM ('success', 'failure', 'timeout');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'batch_status') THEN
    CREATE TYPE batch_status AS ENUM ('in_progress', 'completed', 'partial_failure');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'worker_status') THEN
    CREATE TYPE worker_status AS ENUM ('idle', 'busy', 'draining', 'dead');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'log_level') THEN
    CREATE TYPE log_level AS ENUM ('info', 'warn', 'error');
  END IF;
END $$;

-- 1. Organizations
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(255) NOT NULL,
  slug VARCHAR(255) UNIQUE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- 2. Users
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(255) NOT NULL,
  role user_role DEFAULT 'member' NOT NULL,
  org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- 3. Projects
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID REFERENCES organizations(id) ON DELETE RESTRICT NOT NULL,
  name VARCHAR(255) NOT NULL,
  api_key_hash VARCHAR(255) NOT NULL,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_id_name ON projects(org_id, name);

-- 4. Retry Policies
CREATE TABLE IF NOT EXISTS retry_policies (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id UUID, -- Back-reference, set later or nullable
  strategy retry_strategy NOT NULL,
  max_attempts INT NOT NULL,
  base_delay_ms INT NOT NULL,
  max_delay_ms INT NOT NULL,
  backoff_multiplier DOUBLE PRECISION DEFAULT 1.0 NOT NULL
);

-- 5. Queues
CREATE TABLE IF NOT EXISTS queues (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE NOT NULL,
  name VARCHAR(255) NOT NULL,
  priority INT DEFAULT 0 NOT NULL,
  max_concurrency INT DEFAULT 5 NOT NULL,
  is_paused BOOLEAN DEFAULT FALSE NOT NULL,
  default_retry_policy_id UUID REFERENCES retry_policies(id) ON DELETE SET NULL,
  rate_limit_per_second INT,
  running_count INT DEFAULT 0 NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_queues_project_id_name ON queues(project_id, name);

-- Alter retry_policies to add foreign key to queues (idempotent)
ALTER TABLE retry_policies DROP CONSTRAINT IF EXISTS fk_retry_policies_queue;
ALTER TABLE retry_policies ADD CONSTRAINT fk_retry_policies_queue FOREIGN KEY (queue_id) REFERENCES queues(id) ON DELETE CASCADE;

-- 6. Workers
CREATE TABLE IF NOT EXISTS workers (
  id UUID PRIMARY KEY,
  hostname VARCHAR(255) NOT NULL,
  process_id INT NOT NULL,
  status worker_status DEFAULT 'idle' NOT NULL,
  current_job_count INT DEFAULT 0 NOT NULL,
  max_concurrency INT DEFAULT 10 NOT NULL,
  registered_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  last_heartbeat_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workers_last_heartbeat_at ON workers(last_heartbeat_at);

-- 7. Batches
CREATE TABLE IF NOT EXISTS batches (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id UUID REFERENCES queues(id) ON DELETE CASCADE NOT NULL,
  total_jobs INT DEFAULT 0 NOT NULL,
  completed_jobs INT DEFAULT 0 NOT NULL,
  failed_jobs INT DEFAULT 0 NOT NULL,
  status batch_status DEFAULT 'in_progress' NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- 8. Jobs
CREATE TABLE IF NOT EXISTS jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id UUID REFERENCES queues(id) ON DELETE CASCADE NOT NULL,
  type VARCHAR(255) NOT NULL,
  payload JSONB DEFAULT '{}'::jsonb NOT NULL,
  status job_status DEFAULT 'queued' NOT NULL,
  priority INT DEFAULT 0 NOT NULL,
  run_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  idempotency_key VARCHAR(255),
  attempt_count INT DEFAULT 0 NOT NULL,
  max_attempts INT DEFAULT 3 NOT NULL,
  retry_policy_id UUID REFERENCES retry_policies(id) ON DELETE SET NULL,
  parent_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  batch_id UUID REFERENCES batches(id) ON DELETE SET NULL,
  claimed_by UUID REFERENCES workers(id) ON DELETE SET NULL,
  claimed_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);

-- Indexes for Jobs table
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON jobs(queue_id, status, run_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_idempotency_queue ON jobs(idempotency_key, queue_id) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_jobs_status_partial ON jobs(status) WHERE status IN ('queued', 'scheduled');

-- 9. Job Executions
CREATE TABLE IF NOT EXISTS job_executions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_id UUID REFERENCES jobs(id) ON DELETE CASCADE NOT NULL,
  worker_id UUID REFERENCES workers(id) ON DELETE SET NULL,
  attempt_number INT NOT NULL,
  started_at TIMESTAMP WITH TIME ZONE NOT NULL,
  finished_at TIMESTAMP WITH TIME ZONE,
  status execution_status NOT NULL,
  error_message TEXT,
  error_stack TEXT,
  duration_ms INT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_job_attempt ON job_executions(job_id, attempt_number);

-- 10. Scheduled Jobs (Cron definitions)
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id UUID REFERENCES queues(id) ON DELETE CASCADE NOT NULL,
  job_type VARCHAR(255) NOT NULL,
  payload_template JSONB DEFAULT '{}'::jsonb NOT NULL,
  cron_expression VARCHAR(255) NOT NULL,
  timezone VARCHAR(100) DEFAULT 'UTC' NOT NULL,
  next_run_at TIMESTAMP WITH TIME ZONE NOT NULL,
  is_active BOOLEAN DEFAULT TRUE NOT NULL,
  last_triggered_job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_is_active_next_run ON scheduled_jobs(is_active, next_run_at);

-- 11. Worker Heartbeats (append-only logs)
CREATE TABLE IF NOT EXISTS worker_heartbeats (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  worker_id UUID REFERENCES workers(id) ON DELETE CASCADE NOT NULL,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  cpu_usage DOUBLE PRECISION NOT NULL,
  memory_usage DOUBLE PRECISION NOT NULL,
  active_job_ids JSONB DEFAULT '[]'::jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_timestamp ON worker_heartbeats(timestamp);

-- 12. Job Logs
CREATE TABLE IF NOT EXISTS job_logs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_id UUID REFERENCES jobs(id) ON DELETE CASCADE NOT NULL,
  execution_id UUID REFERENCES job_executions(id) ON DELETE SET NULL,
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  level log_level DEFAULT 'info' NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_logs_job_timestamp ON job_logs(job_id, timestamp);

-- 13. Dead Letter Queue
CREATE TABLE IF NOT EXISTS dead_letter_queue (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  original_job_id UUID REFERENCES jobs(id) ON DELETE CASCADE NOT NULL,
  queue_id UUID REFERENCES queues(id) ON DELETE CASCADE NOT NULL,
  payload JSONB DEFAULT '{}'::jsonb NOT NULL,
  final_error TEXT NOT NULL,
  total_attempts INT NOT NULL,
  moved_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP NOT NULL,
  resolved BOOLEAN DEFAULT FALSE NOT NULL,
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL
);
