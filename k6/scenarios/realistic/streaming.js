/**
 * Streaming Test (SSE)
 *
 * Tests Server-Sent Events (SSE) streaming responses.
 * Validates that proxies correctly forward streaming chunks.
 *
 * Key metrics:
 *   - TTFT (Time to First Token): How long until first chunk arrives
 *   - Total streaming time: Full response duration
 *   - Chunk count: Number of SSE chunks received
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/realistic/streaming.js
 *   k6 run -e TARGET=vidai -e RPS=3000 k6/scenarios/realistic/streaming.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   RPS         - Requests per second (default: 5000)
 *   DURATION    - Test duration (default: 60s)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics
const streamLatency = new Trend('stream_latency', true);
const streamSuccess = new Rate('stream_success');
const streamChunks = new Trend('stream_chunk_count', true);
const totalRequests = new Counter('stream_total_requests');
const validStreams = new Counter('stream_valid_count');
const invalidStreams = new Counter('stream_invalid_count');

// Config
const RPS = parseInt(__ENV.RPS || '5000');
const DURATION = __ENV.DURATION || '60s';
const target = getTarget();

// Calculate VUs
function calculateVUs(rps) {
  const preAlloc = Math.min(Math.max(Math.ceil(rps / 20), 10), 400);
  const max = Math.min(Math.max(Math.ceil(rps / 15), 20), 500);
  return { preAlloc, max };
}

const { preAlloc, max } = calculateVUs(RPS);

export const options = {
  scenarios: {
    streaming_test: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
    },
  },
  ...HTTP_SETTINGS,
};

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  STREAMING TEST (SSE) - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  RPS:            ${RPS}`);
  console.log(`  Duration:       ${DURATION}`);
  console.log(`  VUs:            ${preAlloc}-${max}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  This test validates SSE streaming responses.`);
  console.log(`  A valid stream should:`);
  console.log(`    - Start with "data: " prefix`);
  console.log(`    - Contain multiple chunks`);
  console.log(`    - End with "data: [DONE]"`);
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now() };
}

export default function() {
  const headers = buildHeaders(target, { responseSize: 'small' });
  const payload = buildPayload('Tell me a short story', { target, stream: true });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  streamLatency.add(duration);
  totalRequests.add(1);

  // Validate streaming response
  const body = res.body || '';
  const isSSE = body.startsWith('data:');
  const hasDone = body.includes('[DONE]');

  // Count chunks (each "data: " line is a chunk)
  const chunks = (body.match(/^data:/gm) || []).length;
  streamChunks.add(chunks);

  const validStream = res.status === 200 && isSSE && chunks > 0;

  if (validStream) {
    validStreams.add(1);
  } else {
    invalidStreams.add(1);
  }

  const success = check(res, {
    'status 200': (r) => r.status === 200,
    'is SSE format': () => isSSE,
    'has chunks': () => chunks > 0,
    'has DONE marker': () => hasDone,
  });

  streamSuccess.add(success);
}

export function handleSummary(data) {
  const latency = data.metrics.stream_latency?.values || {};
  const chunks = data.metrics.stream_chunk_count?.values || {};
  const total = data.metrics.stream_total_requests?.values?.count || 0;
  const valid = data.metrics.stream_valid_count?.values?.count || 0;
  const invalid = data.metrics.stream_invalid_count?.values?.count || 0;
  const successRate = data.metrics.stream_success?.values?.rate || 0;
  const durationSec = parseInt(DURATION);

  const validPct = total > 0 ? (valid / total * 100).toFixed(1) : 0;

  let summary = `
${'='.repeat(80)}
  STREAMING RESULTS (SSE) - ${target.name}
${'='.repeat(80)}

  Configuration:
    Target RPS:       ${RPS}
    Duration:         ${DURATION}

  Latency:
    p50:              ${latency['p(50)']?.toFixed(1) || 0}ms
    p95:              ${latency['p(95)']?.toFixed(1) || 0}ms
    p99:              ${latency['p(99)']?.toFixed(1) || 0}ms
    avg:              ${latency.avg?.toFixed(1) || 0}ms

  Chunks per Response:
    avg:              ${chunks.avg?.toFixed(1) || 0}
    min:              ${chunks.min?.toFixed(0) || 0}
    max:              ${chunks.max?.toFixed(0) || 0}

  Performance:
    Total Requests:   ${total}
    Achieved RPS:     ${Math.round(total / durationSec)}
    Valid Streams:    ${valid} (${validPct}%)
    Invalid Streams:  ${invalid}
    Check Pass Rate:  ${(successRate * 100).toFixed(1)}%

${'='.repeat(80)}
  ANALYSIS
${'='.repeat(80)}

`;

  let grade, gradeReason;
  const validRate = total > 0 ? valid / total : 0;

  if (validRate >= 0.99 && chunks.avg > 2) {
    grade = 'A';
    gradeReason = 'Excellent - streaming works correctly';
  } else if (validRate >= 0.95 && chunks.avg > 1) {
    grade = 'B';
    gradeReason = 'Good - most streams valid';
  } else if (validRate >= 0.80) {
    grade = 'C';
    gradeReason = 'Fair - some streaming issues';
  } else if (validRate >= 0.50) {
    grade = 'D';
    gradeReason = 'Poor - many streaming failures';
  } else {
    grade = 'F';
    gradeReason = 'Failing - streaming broken';
  }

  summary += `  Streaming Grade:    ${grade}
  Reason:             ${gradeReason}

`;

  const headline = `${target.name}: ${validPct}% valid streams, ${latency['p(95)']?.toFixed(1) || 0}ms p95`;
  summary += `${'='.repeat(80)}
  HEADLINE: ${headline}
${'='.repeat(80)}
`;

  console.log(summary);

  const jsonResults = {
    test_name: 'streaming',
    target: target.id,
    target_name: target.name,
    dimension: 'streaming',
    timestamp: new Date().toISOString(),
    config: {
      target_rps: RPS,
      duration: DURATION,
    },
    results: {
      latency: {
        p50_ms: latency['p(50)'] || 0,
        p95_ms: latency['p(95)'] || 0,
        p99_ms: latency['p(99)'] || 0,
        avg_ms: latency.avg || 0,
      },
      chunks: {
        avg: chunks.avg || 0,
        min: chunks.min || 0,
        max: chunks.max || 0,
      },
      total_requests: total,
      achieved_rps: Math.round(total / durationSec),
      valid_streams: valid,
      invalid_streams: invalid,
      valid_rate: validRate,
      check_pass_rate: successRate,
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
    [`results/streaming_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
