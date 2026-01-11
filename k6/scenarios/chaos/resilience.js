/**
 * Chaos Resilience Test
 *
 * Tests how gateways handle backend errors.
 * Uses VidaiMock's X-Vidai-Chaos-Drop header to inject errors.
 *
 * CRITICAL: Distinguishes expected (chaos-injected) errors from unexpected (real) errors.
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/chaos/resilience.js
 *   k6 run -e TARGET=vidai -e CHAOS_RATE=20 k6/scenarios/chaos/resilience.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   CHAOS_RATE  - Error injection percentage (default: 10)
 *   RPS         - Requests per second (default: 500)
 *   DURATION    - Test duration (default: 60s)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics for error classification
const expectedErrors = new Counter('chaos_expected_errors');   // Chaos-injected (expected)
const unexpectedErrors = new Counter('chaos_unexpected_errors'); // Real errors (unexpected)
const successfulRequests = new Counter('chaos_successful_requests');
const totalRequests = new Counter('chaos_total_requests');
const chaosLatency = new Trend('chaos_latency', true);

// Config
const CHAOS_RATE = parseInt(__ENV.CHAOS_RATE || '10');
const RPS = parseInt(__ENV.RPS || '500');
const DURATION = __ENV.DURATION || '60s';
const target = getTarget();

export const options = {
  scenarios: {
    chaos_test: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.ceil(RPS / 5),
      maxVUs: Math.ceil(RPS / 2),
    },
  },
  ...HTTP_SETTINGS,
};

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  CHAOS RESILIENCE TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  Chaos Rate:     ${CHAOS_RATE}%`);
  console.log(`  RPS:            ${RPS}`);
  console.log(`  Duration:       ${DURATION}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  NOTE: Errors are classified into:`);
  console.log(`    - Expected: HTTP 500 with "Simulated" body (chaos injection)`);
  console.log(`    - Unexpected: Any other error (real problem)\n`);
  return {};
}

export default function() {
  // Inject chaos errors via header
  const headers = buildHeaders(target, {
    responseSize: 'small',
    chaosDropPct: CHAOS_RATE,
  });
  const payload = buildPayload('Hi', { target });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  totalRequests.add(1);
  chaosLatency.add(duration);

  if (res.status === 200) {
    // Success
    successfulRequests.add(1);
    check(res, {
      'successful response': () => true,
      'has choices': () => {
        try {
          return JSON.parse(res.body).choices?.length > 0;
        } catch {
          return false;
        }
      },
    });
  } else if (res.status === 500 && res.body && res.body.includes('Simulated')) {
    // Expected chaos error - VidaiMock returns "Simulated Internal Server Error"
    expectedErrors.add(1);
    check(res, {
      'chaos error (expected)': () => true,
    });
  } else {
    // Unexpected error - this is a REAL problem
    unexpectedErrors.add(1);
    check(res, {
      'unexpected error': () => false, // Always fail this check
    });
    console.log(`UNEXPECTED ERROR: status=${res.status}, body=${res.body?.substring(0, 100)}`);
  }
}

export function handleSummary(data) {
  const expected = data.metrics.chaos_expected_errors?.values?.count || 0;
  const unexpected = data.metrics.chaos_unexpected_errors?.values?.count || 0;
  const successful = data.metrics.chaos_successful_requests?.values?.count || 0;
  const total = data.metrics.chaos_total_requests?.values?.count || 0;
  const latency = data.metrics.chaos_latency?.values || {};

  const expectedRate = total > 0 ? (expected / total) * 100 : 0;
  const unexpectedRate = total > 0 ? (unexpected / total) * 100 : 0;
  const successRate = total > 0 ? (successful / total) * 100 : 0;

  // Compare expected error rate to configured chaos rate
  const expectedChaosRate = CHAOS_RATE;
  const actualChaosRate = expectedRate;
  const chaosAccuracy = Math.abs(actualChaosRate - expectedChaosRate);

  // Calculate error amplification
  // amplification > 1.0 means proxy added errors
  // amplification = 1.0 means proxy passed through cleanly
  // amplification < 1.0 means proxy absorbed/retried (unlikely without retry config)
  const errorAmplification = expectedChaosRate > 0 ? (expectedRate + unexpectedRate) / expectedChaosRate : 1.0;

  let summary = `
${'='.repeat(80)}
  CHAOS RESILIENCE RESULTS - ${target.name}
${'='.repeat(80)}

  Configuration:
    Configured Chaos Rate: ${CHAOS_RATE}%
    Target RPS:            ${RPS}
    Duration:              ${DURATION}

  Results:
    Total Requests:        ${total}
    Successful:            ${successful} (${successRate.toFixed(2)}%)
    Expected Errors:       ${expected} (${expectedRate.toFixed(2)}%)
    Unexpected Errors:     ${unexpected} (${unexpectedRate.toFixed(2)}%)

  Latency:
    p50:                   ${latency['p(50)']?.toFixed(2) || 0}ms
    p95:                   ${latency['p(95)']?.toFixed(2) || 0}ms
    p99:                   ${latency['p(99)']?.toFixed(2) || 0}ms

${'='.repeat(80)}
  ANALYSIS
${'='.repeat(80)}

  Chaos Accuracy:          ${chaosAccuracy.toFixed(2)}% deviation from ${expectedChaosRate}%
  Error Amplification:     ${errorAmplification.toFixed(2)}x
`;

  let grade, gradeReason;
  if (unexpected > 0) {
    grade = 'F';
    gradeReason = `${unexpected} unexpected errors - proxy is introducing failures`;
  } else if (errorAmplification > 1.1) {
    grade = 'D';
    gradeReason = `Error amplification ${errorAmplification.toFixed(2)}x - proxy making things worse`;
  } else if (errorAmplification > 1.05) {
    grade = 'C';
    gradeReason = `Minor error amplification (${errorAmplification.toFixed(2)}x)`;
  } else if (errorAmplification < 0.95) {
    grade = 'A+';
    gradeReason = `Proxy absorbing errors (retry/circuit breaker active)`;
  } else {
    grade = 'A';
    gradeReason = 'Clean passthrough of errors';
  }

  summary += `
  Resilience Grade:        ${grade}
  Reason:                  ${gradeReason}

${'='.repeat(80)}
`;

  const headline = unexpected > 0
    ? `${target.name}: FAIL - ${unexpected} unexpected errors`
    : `${target.name}: Grade ${grade} - ${successRate.toFixed(1)}% success under ${CHAOS_RATE}% chaos`;

  summary += `  HEADLINE: ${headline}\n${'='.repeat(80)}\n`;

  console.log(summary);

  const jsonResults = {
    test_name: 'chaos_resilience',
    target: target.id,
    target_name: target.name,
    dimension: 'chaos',
    timestamp: new Date().toISOString(),
    config: {
      chaos_rate_pct: CHAOS_RATE,
      rps: RPS,
      duration: DURATION,
    },
    results: {
      total_requests: total,
      successful_requests: successful,
      expected_errors: expected,
      unexpected_errors: unexpected,
      success_rate: successRate / 100,
      expected_error_rate: expectedRate / 100,
      unexpected_error_rate: unexpectedRate / 100,
    },
    analysis: {
      chaos_accuracy: chaosAccuracy,
      error_amplification: errorAmplification,
      grade: grade,
      grade_reason: gradeReason,
    },
    latency: {
      p50_ms: latency['p(50)'] || 0,
      p95_ms: latency['p(95)'] || 0,
      p99_ms: latency['p(99)'] || 0,
      avg_ms: latency.avg || 0,
    },
    summary: { headline: headline },
  };

  return {
    stdout: summary,
    [`results/chaos_resilience_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
