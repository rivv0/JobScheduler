import { calculateRetryDelay } from '../db/retry.js';

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`❌ Assertion failed: ${msg}`);
    process.exit(1);
  }
}

async function run() {
  console.log('--- Running Retry Math Unit Tests ---');

  // Test Case 1: Fixed Policy
  const fixedPolicy = { strategy: 'fixed' as const, base_delay_ms: 1000, max_delay_ms: 5000, backoff_multiplier: 2.0, max_attempts: 5 };
  assert(calculateRetryDelay(fixedPolicy, 1, false) === 1000, 'Fixed attempt 1 delay is 1000');
  assert(calculateRetryDelay(fixedPolicy, 2, false) === 1000, 'Fixed attempt 2 delay is 1000');
  assert(calculateRetryDelay(fixedPolicy, 3, false) === 1000, 'Fixed attempt 3 delay is 1000');
  console.log('✅ Fixed backoff formula passed.');

  // Test Case 2: Linear Policy
  const linearPolicy = { strategy: 'linear' as const, base_delay_ms: 1000, max_delay_ms: 5000, backoff_multiplier: 2.0, max_attempts: 5 };
  assert(calculateRetryDelay(linearPolicy, 1, false) === 1000, 'Linear attempt 1 delay is 1000');
  assert(calculateRetryDelay(linearPolicy, 2, false) === 2000, 'Linear attempt 2 delay is 2000');
  assert(calculateRetryDelay(linearPolicy, 3, false) === 3000, 'Linear attempt 3 delay is 3000');
  console.log('✅ Linear backoff formula passed.');

  // Test Case 3: Exponential Policy
  const exponentialPolicy = { strategy: 'exponential' as const, base_delay_ms: 1000, max_delay_ms: 5000, backoff_multiplier: 2.0, max_attempts: 5 };
  // retry sequence: min(base * mult^(attempt-1), max)
  // retry 1 (attempt 1 failed): 1000 * 2^0 = 1000
  // retry 2 (attempt 2 failed): 1000 * 2^1 = 2000
  // retry 3 (attempt 3 failed): 1000 * 2^2 = 4000
  // retry 4 (attempt 4 failed): 1000 * 2^3 = 8000 -> max_delay ceiling = 5000
  assert(calculateRetryDelay(exponentialPolicy, 1, false) === 1000, 'Exponential retry 1 is 1000');
  assert(calculateRetryDelay(exponentialPolicy, 2, false) === 2000, 'Exponential retry 2 is 2000');
  assert(calculateRetryDelay(exponentialPolicy, 3, false) === 4000, 'Exponential retry 3 is 4000');
  assert(calculateRetryDelay(exponentialPolicy, 4, false) === 5000, 'Exponential retry 4 is 5000 (capped at max_delay_ms)');
  console.log('✅ Exponential backoff formula passed.');

  console.log('🎉 ALL RETRY MATH TESTS PASSED SUCCESSFULLY!');
  process.exit(0);
}

run();
