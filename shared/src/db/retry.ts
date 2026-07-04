import { RetryPolicy } from '../types/index.js';

/**
 * Calculates the retry delay in milliseconds based on a retry policy and the attempt number.
 * Supports:
 * - Fixed: delay = base_delay_ms
 * - Linear: delay = base_delay_ms * attempt_number
 * - Exponential: delay = min(base_delay_ms * (backoff_multiplier ^ (attempt_number - 1)), max_delay_ms)
 * 
 * If applyJitter is true, adds random jitter: delay * (0.5 + Math.random() * 0.5)
 * 
 * @param policy The RetryPolicy config
 * @param attemptNumber The attempt number that just failed (1-indexed, i.e., 1 for the first failure)
 * @param applyJitter Whether to apply random jitter (default true, set to false for unit test assertions)
 */
export function calculateRetryDelay(
  policy: Omit<RetryPolicy, 'id' | 'queue_id'>, 
  attemptNumber: number,
  applyJitter: boolean = true
): number {
  let delay = policy.base_delay_ms;

  switch (policy.strategy) {
    case 'fixed':
      delay = policy.base_delay_ms;
      break;
    case 'linear':
      delay = policy.base_delay_ms * attemptNumber;
      break;
    case 'exponential':
      const multiplier = policy.backoff_multiplier !== undefined ? policy.backoff_multiplier : 2.0;
      const exponentialDelay = policy.base_delay_ms * Math.pow(multiplier, attemptNumber - 1);
      delay = Math.min(exponentialDelay, policy.max_delay_ms);
      break;
    default:
      delay = policy.base_delay_ms;
  }

  if (!applyJitter) {
    return Math.round(delay);
  }

  // Add random jitter (50% to 100% of the calculated delay)
  const jitterFactor = 0.5 + Math.random() * 0.5;
  return Math.round(delay * jitterFactor);
}
