/**
 * Realistic Latency Test
 *
 * Tests proxy behavior when backend has real LLM-like latency.
 * Uses VidaiMock's X-Vidai-Latency header to inject artificial delay.
 *
 * This measures proxy OVERHEAD, not total latency.
 * Overhead = measured_latency - injected_latency
 *
 * Latency profiles:
 *   - fast:   200ms (GPT-3.5, Claude Haiku)
 *   - slow:   500ms (GPT-4, Claude Opus)
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/realistic/latency.js
 *   k6 run -e TARGET=vidai -e LATENCY=fast k6/scenarios/realistic/latency.js
 *   k6 run -e TARGET=vidai -e LATENCY=slow -e RPS=1000 k6/scenarios/realistic/latency.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   LATENCY     - Latency profile: fast, slow (default: fast)
 *   RPS         - Requests per second (default: 2000 for fast, 1000 for slow)
 *   DURATION    - Test duration (default: 60s)
 *   JITTER      - Latency jitter 0-1 (default: 0.2)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, LLM_LATENCIES, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics
const latencyMetric = new Trend('realistic_latency', true);
const overheadMetric = new Trend('realistic_overhead', true);
const successRate = new Rate('realistic_success');
const totalRequests = new Counter('realistic_total_requests');

// Config
const LATENCY_PROFILE = __ENV.LATENCY || 'fast';
const JITTER = parseFloat(__ENV.JITTER || '0.2');
const DURATION = __ENV.DURATION || '60s';
const target = getTarget();

// Latency config based on profile
const LATENCY_CONFIG = {
  fast: { ms: 200, rps: 2000, description: 'GPT-3.5, Claude Haiku' },
  slow: { ms: 500, rps: 1000, description: 'GPT-4, Claude Opus' },
};

const config = LATENCY_CONFIG[LATENCY_PROFILE] || LATENCY_CONFIG.fast;
const RPS = parseInt(__ENV.RPS || String(config.rps));
const INJECTED_LATENCY_MS = config.ms;

// Calculate VUs for latency tests (need more VUs when latency is high)
function calculateVUs(rps, latencyMs) {
  // With 500ms latency, each VU can only do ~2 req/s
  // So for 1000 RPS with 500ms latency, need ~500 VUs
  const reqPerVuPerSec = 1000 / (latencyMs + 50);  // +50ms for overhead
  const preAlloc = Math.min(Math.max(Math.ceil(rps / reqPerVuPerSec), 50), 600);
  const max = Math.min(Math.max(Math.ceil(rps / reqPerVuPerSec * 1.5), 100), 800);
  return { preAlloc, max };
}

const { preAlloc, max } = calculateVUs(RPS, INJECTED_LATENCY_MS);

export const options = {
  scenarios: {
    latency_test: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
      tags: { latency_profile: LATENCY_PROFILE },
    },
  },
  ...HTTP_SETTINGS,
};

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  REALISTIC LATENCY TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:           ${target.name}`);
  console.log(`  Latency Profile:  ${LATENCY_PROFILE} (${config.description})`);
  console.log(`  Injected Latency: ${INJECTED_LATENCY_MS}ms`);
  console.log(`  Jitter:           ±${(JITTER * 100).toFixed(0)}%`);
  console.log(`  RPS:              ${RPS}`);
  console.log(`  Duration:         ${DURATION}`);
  console.log(`  VUs:              ${preAlloc}-${max}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  This test measures proxy OVERHEAD, not total latency.`);
  console.log(`  Overhead = measured_latency - ${INJECTED_LATENCY_MS}ms`);
  console.log(`  A good proxy should add minimal overhead regardless of backend latency.`);
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now(), injectedLatency: INJECTED_LATENCY_MS };
}

export default function() {
  const headers = buildHeaders(target, {
    responseSize: 'small',
    latencyMs: INJECTED_LATENCY_MS,
    jitter: JITTER,
  });
  const payload = buildPayload('Test message for latency benchmark', { target });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id, latency_profile: LATENCY_PROFILE },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  // Track total latency
  latencyMetric.add(duration);
  totalRequests.add(1);

  // Calculate and track overhead (measured - injected)
  // Account for jitter: minimum expected is latency * (1 - jitter)
  const minExpected = INJECTED_LATENCY_MS * (1 - JITTER);
  const overhead = Math.max(0, duration - minExpected);
  overheadMetric.add(overhead);

  const success = check(res, {
    'status 200': (r) => r.status === 200,
    'latency reasonable': () => duration >= minExpected && duration < INJECTED_LATENCY_MS * 3,
  });

  successRate.add(success);
}

export function handleSummary(data) {
  const latency = data.metrics.realistic_latency?.values || {};
  const overhead = data.metrics.realistic_overhead?.values || {};
  const total = data.metrics.realistic_total_requests?.values?.count || 0;
  const success = data.metrics.realistic_success?.values?.rate || 0;
  const durationSec = parseInt(DURATION);

  const overheadP50 = overhead['p(50)'] || 0;
  const overheadP95 = overhead['p(95)'] || 0;
  const overheadP99 = overhead['p(99)'] || 0;

  let summary = `
${'='.repeat(80)}
  REALISTIC LATENCY RESULTS - ${target.name}
${'='.repeat(80)}

  Configuration:
    Latency Profile:  ${LATENCY_PROFILE} (${config.description})
    Injected Latency: ${INJECTED_LATENCY_MS}ms ± ${(JITTER * 100).toFixed(0)}%
    Target RPS:       ${RPS}
    Duration:         ${DURATION}

  Total Latency (injected + overhead):
    p50:              ${latency['p(50)']?.toFixed(1) || 0}ms
    p95:              ${latency['p(95)']?.toFixed(1) || 0}ms
    p99:              ${latency['p(99)']?.toFixed(1) || 0}ms
    avg:              ${latency.avg?.toFixed(1) || 0}ms

  Proxy Overhead (measured - injected):
    p50:              ${overheadP50.toFixed(1)}ms
    p95:              ${overheadP95.toFixed(1)}ms
    p99:              ${overheadP99.toFixed(1)}ms
    avg:              ${overhead.avg?.toFixed(1) || 0}ms

  Performance:
    Total Requests:   ${total}
    Achieved RPS:     ${Math.round(total / durationSec)}
    Success Rate:     ${(success * 100).toFixed(1)}%

${'='.repeat(80)}
  ANALYSIS
${'='.repeat(80)}

`;

  // Analyze overhead consistency
  let grade, gradeReason;
  if (overheadP95 < 10) {
    grade = 'A';
    gradeReason = 'Excellent - minimal overhead even with backend latency';
  } else if (overheadP95 < 25) {
    grade = 'B';
    gradeReason = 'Good - low overhead';
  } else if (overheadP95 < 50) {
    grade = 'C';
    gradeReason = 'Fair - moderate overhead';
  } else if (overheadP95 < 100) {
    grade = 'D';
    gradeReason = 'Poor - high overhead';
  } else {
    grade = 'F';
    gradeReason = 'Failing - excessive overhead';
  }

  summary += `  Overhead Grade:     ${grade}
  Reason:             ${gradeReason}

`;

  const headline = `${target.name}: ${overheadP95.toFixed(1)}ms overhead @ ${LATENCY_PROFILE} (${INJECTED_LATENCY_MS}ms backend)`;
  summary += `${'='.repeat(80)}
  HEADLINE: ${headline}
${'='.repeat(80)}
`;

  console.log(summary);

  const jsonResults = {
    test_name: 'realistic_latency',
    target: target.id,
    target_name: target.name,
    dimension: 'latency',
    timestamp: new Date().toISOString(),
    config: {
      latency_profile: LATENCY_PROFILE,
      injected_latency_ms: INJECTED_LATENCY_MS,
      jitter: JITTER,
      target_rps: RPS,
      duration: DURATION,
    },
    results: {
      total_latency: {
        p50_ms: latency['p(50)'] || 0,
        p95_ms: latency['p(95)'] || 0,
        p99_ms: latency['p(99)'] || 0,
        avg_ms: latency.avg || 0,
      },
      overhead: {
        p50_ms: overheadP50,
        p95_ms: overheadP95,
        p99_ms: overheadP99,
        avg_ms: overhead.avg || 0,
      },
      total_requests: total,
      achieved_rps: Math.round(total / durationSec),
      success_rate: success,
    },
    analysis: {
      grade: grade,
      grade_reason: gradeReason,
    },
    summary: {
      headline: headline,
    },
  };

  return {
    stdout: summary,
    [`results/latency_${LATENCY_PROFILE}_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
