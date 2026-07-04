export type UserRole = 'admin' | 'member';
export type RetryStrategy = 'fixed' | 'linear' | 'exponential';
export type JobStatus = 'queued' | 'scheduled' | 'claimed' | 'running' | 'completed' | 'failed' | 'dead_letter' | 'cancelled';
export type ExecutionStatus = 'success' | 'failure' | 'timeout';
export type BatchStatus = 'in_progress' | 'completed' | 'partial_failure';
export type WorkerStatus = 'idle' | 'busy' | 'draining' | 'dead';
export type LogLevel = 'info' | 'warn' | 'error';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  created_at: Date;
}

export interface User {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  org_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Project {
  id: string;
  org_id: string;
  name: string;
  api_key_hash: string;
  created_by: string | null;
  created_at: Date;
}

export interface Queue {
  id: string;
  project_id: string;
  name: string;
  priority: number;
  max_concurrency: number;
  is_paused: boolean;
  default_retry_policy_id: string | null;
  rate_limit_per_second: number | null;
  created_at: Date;
}

export interface RetryPolicy {
  id: string;
  queue_id: string | null;
  strategy: RetryStrategy;
  max_attempts: number;
  base_delay_ms: number;
  max_delay_ms: number;
  backoff_multiplier: number;
}

export interface Job {
  id: string;
  queue_id: string;
  type: string;
  payload: any;
  status: JobStatus;
  priority: number;
  run_at: Date;
  idempotency_key: string | null;
  attempt_count: number;
  max_attempts: number;
  retry_policy_id: string | null;
  parent_job_id: string | null;
  batch_id: string | null;
  claimed_by: string | null;
  claimed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface JobExecution {
  id: string;
  job_id: string;
  worker_id: string | null;
  attempt_number: number;
  started_at: Date;
  finished_at: Date | null;
  status: ExecutionStatus;
  error_message: string | null;
  error_stack: string | null;
  duration_ms: number | null;
}

export interface ScheduledJob {
  id: string;
  queue_id: string;
  job_type: string;
  payload_template: any;
  cron_expression: string;
  timezone: string;
  next_run_at: Date;
  is_active: boolean;
  last_triggered_job_id: string | null;
  created_at: Date;
}

export interface Batch {
  id: string;
  queue_id: string;
  total_jobs: number;
  completed_jobs: number;
  failed_jobs: number;
  status: BatchStatus;
  created_at: Date;
}

export interface Worker {
  id: string;
  hostname: string;
  process_id: number;
  status: WorkerStatus;
  current_job_count: number;
  max_concurrency: number;
  registered_at: Date;
  last_heartbeat_at: Date;
}

export interface WorkerHeartbeat {
  id: string;
  worker_id: string;
  timestamp: Date;
  cpu_usage: number;
  memory_usage: number;
  active_job_ids: string[];
}

export interface JobLog {
  id: string;
  job_id: string;
  execution_id: string | null;
  timestamp: Date;
  level: LogLevel;
  message: string;
}

export interface DeadLetterQueue {
  id: string;
  original_job_id: string;
  queue_id: string;
  payload: any;
  final_error: string;
  total_attempts: number;
  moved_at: Date;
  resolved: boolean;
  resolved_by: string | null;
}
