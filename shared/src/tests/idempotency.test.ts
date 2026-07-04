import { getClient, query } from '../db/client.js';

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`❌ Assertion failed: ${msg}`);
    process.exit(1);
  }
}

async function run() {
  console.log('--- Running Idempotency Key Constraint Race Tests ---');

  // 1. Fetch or create a queue
  const queueRes = await query('SELECT id FROM queues LIMIT 1');
  if (queueRes.rows.length === 0) {
    console.error('No queues found in database. Run database seed or start API first.');
    process.exit(1);
  }
  const queueId = queueRes.rows[0].id;
  const key = `test-key-${Date.now()}`;

  // 2. Fire 10 concurrent insertion statements
  console.log(`Firing 10 concurrent insert requests for queue ${queueId} with idempotency key ${key}...`);
  
  const results = await Promise.all(
    Array.from({ length: 10 }, async (_, i) => {
      const client = await getClient();
      try {
        const res = await client.query(
          `INSERT INTO jobs (queue_id, type, payload, status, idempotency_key, max_attempts)
           VALUES ($1, $2, $3, 'queued', $4, 3)
           RETURNING id`,
          [queueId, 'send_email', JSON.stringify({ i }), key]
        );
        return { success: true, jobId: res.rows[0].id, error: null };
      } catch (err: any) {
        return { success: false, jobId: null, error: err };
      } finally {
        client.release();
      }
    })
  );

  const successes = results.filter(r => r.success);
  const failures = results.filter(r => !r.success);

  console.log(`Results: ${successes.length} succeeded, ${failures.length} failed.`);

  // Assert exactly 1 succeeds
  assert(successes.length === 1, `Exactly 1 insertion should succeed (actual: ${successes.length})`);
  assert(failures.length === 9, `Exactly 9 insertions should fail (actual: ${failures.length})`);

  // Assert all failures are database unique constraint violations (code 23505)
  failures.forEach((f, idx) => {
    assert(f.error.code === '23505', `Failure #${idx + 1} should be unique violation error code 23505 (actual: ${f.error.code})`);
  });

  console.log('✅ DB unique constraint on idempotency key verified under concurrent race conditions!');
  process.exit(0);
}

run();
