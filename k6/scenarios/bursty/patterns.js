/**
 * Bursty Traffic Patterns Test
 *
 * Tests how gateways handle realistic traffic patterns with spikes and waves.
 * Production traffic is never constant - this tests resilience to bursts.
 *
 * Patterns:
 *   - spike:     500 RPS → 5000 RPS → 500 RPS (sudden surge)
 *   - wave:      Sine wave 1000-4000 RPS (gradual changes)
 *   - staircase: Step increases 1000 → 2000 → 3000 → 4000 (capacity test)
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/bursty/patterns.js
 *   k6 run -e TARGET=vidai -e PATTERN=spike k6/scenarios/bursty/patterns.js
 *   k6 run -e TARGET=vidai -e PATTERN=wave k6/scenarios/bursty/patterns.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   PATTERN     - Traffic pattern: spike, wave, staircase (default: spike)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics
const burstLatency = new Trend('burst_latency', true);
const burstSuccess = new Rate('burst_success');
const totalRequests = new Counter('burst_total_requests');

// Config
const PATTERN = __ENV.PATTERN || 'spike';
const target = getTarget();

// Pattern definitions
const PATTERNS = {
  spike: {
    description: 'Sudden traffic surge: 500 → 5000 → 500 RPS',
    stages: [
      { duration: '10s', target: 500 },    // Baseline
      { duration: '5s', target: 5000 },    // Spike up
      { duration: '15s', target: 5000 },   // Hold spike
      { duration: '5s', target: 500 },     // Drop
      { duration: '15s', target: 500 },    // Recovery
      { duration: '5s', target: 5000 },    // Second spike
      { duration: '15s', target: 5000 },   // Hold
      { duration: '5s', target: 500 },     // Drop
      { duration: '15s', target: 500 },    // Final recovery
    ],
  },
  wave: {
    description: 'Gradual sine wave: 1000-4000 RPS',
    stages: [
      { duration: '10s', target: 1000 },   // Start low
      { duration: '15s', target: 4000 },   // Rise
      { duration: '15s', target: 1000 },   // Fall
      { duration: '15s', target: 4000 },   // Rise
      { duration: '15s', target: 1000 },   // Fall
      { duration: '15s', target: 4000 },   // Rise
      { duration: '15s', target: 1000 },   // Fall
    ],
  },
  staircase: {
    description: 'Step increases: 1000 → 2000 → 3000 → 4000 RPS',
    stages: [
      { duration: '15s', target: 1000 },   // Step 1
      { duration: '15s', target: 2000 },   // Step 2
      { duration: '15s', target: 3000 },   // Step 3
      { duration: '15s', target: 4000 },   // Step 4 (peak)
      { duration: '15s', target: 4000 },   // Hold peak
      { duration: '10s', target: 1000 },   // Drop
      { duration: '15s', target: 1000 },   // Recovery
    ],
  },
};

const pattern = PATTERNS[PATTERN] || PATTERNS.spike;

// Calculate max VUs needed for pattern
const maxRPS = Math.max(...pattern.stages.map(s => s.target));
const preAlloc = Math.min(Math.max(Math.ceil(maxRPS / 20), 50), 400);
const maxVUs = Math.min(Math.max(Math.ceil(maxRPS / 15), 100), 600);

export const options = {
  scenarios: {
    bursty_traffic: {
      executor: 'ramping-arrival-rate',
      startRate: pattern.stages[0].target,
      timeUnit: '1s',
      stages: pattern.stages,
      preAllocatedVUs: preAlloc,
      maxVUs: maxVUs,
    },
  },
  ...HTTP_SETTINGS,
};

export function setup() {
  const totalDuration = pattern.stages.reduce((sum, s) => sum + parseInt(s.duration), 0);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  BURSTY TRAFFIC TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  Pattern:        ${PATTERN}`);
  console.log(`  Description:    ${pattern.description}`);
  console.log(`  Total Duration: ${totalDuration}s`);
  console.log(`  Max RPS:        ${maxRPS}`);
  console.log(`  VUs:            ${preAlloc}-${maxVUs}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  Stages:`);
  let time = 0;
  pattern.stages.forEach((stage, i) => {
    const dur = parseInt(stage.duration);
    console.log(`    ${String(time).padStart(3)}s - ${String(time + dur).padStart(3)}s: ${stage.target} RPS`);
    time += dur;
  });
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now(), pattern: PATTERN };
}

export default function() {
  const headers = buildHeaders(target, { responseSize: 'small' });
  const payload = buildPayload('Test burst traffic', { target });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id, pattern: PATTERN },
    timeout: '10s',
  });
  const duration = Date.now() - start;

  burstLatency.add(duration);
  totalRequests.add(1);

  const success = check(res, {
    'status 200': (r) => r.status === 200,
  });

  burstSuccess.add(success);
}

export function handleSummary(data) {
  const latency = data.metrics.burst_latency?.values || {};
  const total = data.metrics.burst_total_requests?.values?.count || 0;
  const successRate = data.metrics.burst_success?.values?.rate || 0;
  const httpFailed = data.metrics.http_req_failed?.values?.rate || 0;

  // Calculate total test duration from stages
  const totalDuration = pattern.stages.reduce((sum, s) => sum + parseInt(s.duration), 0);
  const avgRPS = total / totalDuration;

  let summary = `
${'='.repeat(80)}
  BURSTY TRAFFIC RESULTS - ${target.name}
${'='.repeat(80)}

  Configuration:
    Pattern:          ${PATTERN}
    Description:      ${pattern.description}
    Total Duration:   ${totalDuration}s
    Max Target RPS:   ${maxRPS}

  Latency:
    p50:              ${latency['p(50)']?.toFixed(1) || 0}ms
    p95:              ${latency['p(95)']?.toFixed(1) || 0}ms
    p99:              ${latency['p(99)']?.toFixed(1) || 0}ms
    max:              ${latency.max?.toFixed(1) || 0}ms

  Performance:
    Total Requests:   ${total}
    Average RPS:      ${Math.round(avgRPS)}
    Success Rate:     ${(successRate * 100).toFixed(1)}%
    Error Rate:       ${(httpFailed * 100).toFixed(2)}%

${'='.repeat(80)}
  ANALYSIS
${'='.repeat(80)}

`;

  // Grade based on error rate under burst
  let grade, gradeReason;
  if (httpFailed < 0.001 && latency['p(99)'] < 100) {
    grade = 'A';
    gradeReason = 'Excellent - handles bursts with no errors and low latency';
  } else if (httpFailed < 0.01 && latency['p(99)'] < 200) {
    grade = 'B';
    gradeReason = 'Good - minimal errors under burst';
  } else if (httpFailed < 0.05 && latency['p(99)'] < 500) {
    grade = 'C';
    gradeReason = 'Fair - some degradation under burst';
  } else if (httpFailed < 0.10) {
    grade = 'D';
    gradeReason = 'Poor - significant errors under burst';
  } else {
    grade = 'F';
    gradeReason = 'Failing - cannot handle burst traffic';
  }

  summary += `  Burst Handling Grade: ${grade}
  Reason:               ${gradeReason}

`;

  const headline = `${target.name}: ${PATTERN} pattern, ${(httpFailed * 100).toFixed(1)}% errors, ${latency['p(95)']?.toFixed(1) || 0}ms p95`;
  summary += `${'='.repeat(80)}
  HEADLINE: ${headline}
${'='.repeat(80)}
`;

  console.log(summary);

  const jsonResults = {
    test_name: 'bursty_patterns',
    target: target.id,
    target_name: target.name,
    dimension: 'bursty',
    timestamp: new Date().toISOString(),
    config: {
      pattern: PATTERN,
      description: pattern.description,
      stages: pattern.stages,
      max_rps: maxRPS,
      total_duration_s: totalDuration,
    },
    results: {
      latency: {
        p50_ms: latency['p(50)'] || 0,
        p95_ms: latency['p(95)'] || 0,
        p99_ms: latency['p(99)'] || 0,
        max_ms: latency.max || 0,
        avg_ms: latency.avg || 0,
      },
      total_requests: total,
      average_rps: Math.round(avgRPS),
      success_rate: successRate,
      error_rate: httpFailed,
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
    [`results/bursty_${PATTERN}_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
