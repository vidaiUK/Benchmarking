/**
 * Payload Size Matrix Test
 *
 * Tests how gateways handle different response payload sizes.
 * Uses VidaiMock's X-Response-Size header to control response size.
 *
 * Modes:
 *   - isolated: Test each size (small/medium/large) separately
 *   - mixed: Test mixed distributions (chat-heavy, code-heavy, doc-heavy)
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/payloads/size_matrix.js
 *   k6 run -e TARGET=vidai -e MODE=mixed k6/scenarios/payloads/size_matrix.js
 *   k6 run -e TARGET=vidai -e SIZE=large k6/scenarios/payloads/size_matrix.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   MODE        - Test mode: isolated (default), mixed
 *   SIZE        - For isolated mode: small, medium, large (default: all)
 *   DISTRIBUTION - For mixed mode: chat, code, doc (default: chat)
 *   RPS         - Requests per second (default: 5000)
 *   DURATION    - Test duration (default: 30s)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, RESPONSE_SIZES, PAYLOAD_DISTRIBUTIONS, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics per size
const sizeLatency = {
  small: new Trend('payload_latency_small', true),
  medium: new Trend('payload_latency_medium', true),
  large: new Trend('payload_latency_large', true),
};
const sizeSuccess = {
  small: new Rate('payload_success_small'),
  medium: new Rate('payload_success_medium'),
  large: new Rate('payload_success_large'),
};
const sizeRequests = {
  small: new Counter('payload_requests_small'),
  medium: new Counter('payload_requests_medium'),
  large: new Counter('payload_requests_large'),
};
const totalRequests = new Counter('payload_total_requests');

// Config
const MODE = __ENV.MODE || 'isolated';
const SIZE = __ENV.SIZE || 'all';  // For isolated mode
const DISTRIBUTION = __ENV.DISTRIBUTION || 'chat';  // For mixed mode
const RPS = parseInt(__ENV.RPS || '5000');
const DURATION = __ENV.DURATION || '30s';
const target = getTarget();

// Distribution definitions (percentages sum to 100)
const DISTRIBUTIONS = {
  chat: { small: 70, medium: 25, large: 5 },    // Chat-heavy: mostly short responses
  code: { small: 20, medium: 60, large: 20 },   // Code-heavy: medium responses
  doc: { small: 10, medium: 30, large: 60 },    // Doc-heavy: large responses
};

// Calculate VUs - more conservative for payload tests
function calculateVUs(rps) {
  const preAlloc = Math.min(Math.max(Math.ceil(rps / 20), 10), 400);
  const max = Math.min(Math.max(Math.ceil(rps / 15), 20), 500);
  return { preAlloc, max };
}

// Build scenarios based on mode
function buildScenarios() {
  const { preAlloc, max } = calculateVUs(RPS);

  if (MODE === 'mixed') {
    // Single scenario with mixed sizes
    return {
      mixed_payload: {
        executor: 'constant-arrival-rate',
        rate: RPS,
        timeUnit: '1s',
        duration: DURATION,
        preAllocatedVUs: preAlloc,
        maxVUs: max,
        tags: { mode: 'mixed', distribution: DISTRIBUTION },
      },
    };
  }

  // Isolated mode - test each size separately
  const scenarios = {};
  const sizes = SIZE === 'all' ? ['small', 'medium', 'large'] : [SIZE];
  let startTime = 0;

  sizes.forEach(size => {
    scenarios[`size_${size}`] = {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
      startTime: `${startTime}s`,
      tags: { mode: 'isolated', size: size },
      env: { CURRENT_SIZE: size },
    };
    startTime += parseInt(DURATION) + 5;  // Gap between sizes
  });

  return scenarios;
}

export const options = {
  scenarios: buildScenarios(),
  ...HTTP_SETTINGS,
};

export function setup() {
  const scenarios = buildScenarios();
  const totalDuration = Object.values(scenarios).reduce((sum, s) => {
    return sum + parseInt(s.duration) + 5;
  }, 0);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  PAYLOAD SIZE TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  Mode:           ${MODE}`);
  if (MODE === 'mixed') {
    const dist = DISTRIBUTIONS[DISTRIBUTION];
    console.log(`  Distribution:   ${DISTRIBUTION} (${dist.small}% small, ${dist.medium}% medium, ${dist.large}% large)`);
  } else {
    console.log(`  Sizes:          ${SIZE === 'all' ? 'small, medium, large' : SIZE}`);
  }
  console.log(`  RPS:            ${RPS}`);
  console.log(`  Duration:       ${DURATION} per size`);
  console.log(`  Total Duration: ~${totalDuration}s`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  Response Sizes (from VidaiMock):`);
  console.log(`    small:  ~${RESPONSE_SIZES.small.expectedBytes} bytes`);
  console.log(`    medium: ~${RESPONSE_SIZES.medium.expectedBytes} bytes`);
  console.log(`    large:  ~${RESPONSE_SIZES.large.expectedBytes} bytes`);
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now() };
}

// Select size based on distribution
function selectSize() {
  if (MODE === 'isolated') {
    return __ENV.CURRENT_SIZE || 'small';
  }

  // Mixed mode - probabilistic selection
  const dist = DISTRIBUTIONS[DISTRIBUTION];
  const roll = Math.random() * 100;

  if (roll < dist.small) return 'small';
  if (roll < dist.small + dist.medium) return 'medium';
  return 'large';
}

export default function() {
  const size = selectSize();

  const headers = buildHeaders(target, { responseSize: size });
  const payload = buildPayload('Test message for payload size benchmark', { target });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id, size: size },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  // Track metrics per size
  sizeLatency[size].add(duration);
  sizeRequests[size].add(1);
  totalRequests.add(1);

  const success = check(res, {
    'status 200': (r) => r.status === 200,
    'has choices': (r) => {
      try {
        return JSON.parse(r.body).choices?.length > 0;
      } catch {
        return false;
      }
    },
  });

  sizeSuccess[size].add(success);
}

export function handleSummary(data) {
  const results = {
    small: { requests: 0, p50: 0, p95: 0, p99: 0, success_rate: 0 },
    medium: { requests: 0, p50: 0, p95: 0, p99: 0, success_rate: 0 },
    large: { requests: 0, p50: 0, p95: 0, p99: 0, success_rate: 0 },
  };

  // Extract per-size metrics
  for (const size of ['small', 'medium', 'large']) {
    const latencyMetric = data.metrics[`payload_latency_${size}`];
    const requestsMetric = data.metrics[`payload_requests_${size}`];
    const successMetric = data.metrics[`payload_success_${size}`];

    if (requestsMetric?.values?.count > 0) {
      results[size] = {
        requests: requestsMetric.values.count,
        p50: latencyMetric?.values?.['p(50)'] || 0,
        p95: latencyMetric?.values?.['p(95)'] || 0,
        p99: latencyMetric?.values?.['p(99)'] || 0,
        avg: latencyMetric?.values?.avg || 0,
        success_rate: successMetric?.values?.rate || 0,
      };
    }
  }

  const total = data.metrics.payload_total_requests?.values?.count || 0;
  const durationSec = parseInt(DURATION);

  let summary = `
${'='.repeat(80)}
  PAYLOAD SIZE RESULTS - ${target.name}
${'='.repeat(80)}

  Configuration:
    Mode:           ${MODE}
    ${MODE === 'mixed' ? `Distribution:   ${DISTRIBUTION}` : `Sizes:          ${SIZE}`}
    Target RPS:     ${RPS}
    Duration:       ${DURATION}

  Results by Size:
    Size   | Requests |   p50   |   p95   |   p99   | Success
    -------|----------|---------|---------|---------|--------
`;

  for (const size of ['small', 'medium', 'large']) {
    const r = results[size];
    if (r.requests > 0) {
      const successPct = (r.success_rate * 100).toFixed(1);
      summary += `    ${size.padEnd(6)} | ${String(r.requests).padStart(8)} | ${r.p50.toFixed(1).padStart(5)}ms | ${r.p95.toFixed(1).padStart(5)}ms | ${r.p99.toFixed(1).padStart(5)}ms | ${successPct.padStart(5)}%\n`;
    }
  }

  summary += `
  Total Requests: ${total}
  Achieved RPS:   ${Math.round(total / durationSec)}

${'='.repeat(80)}
`;

  // Build headline
  const sizes = Object.entries(results).filter(([_, r]) => r.requests > 0);
  let headline;
  if (sizes.length === 1) {
    const [size, r] = sizes[0];
    headline = `${target.name}: ${size} payload @ ${r.p95.toFixed(1)}ms p95`;
  } else {
    const smallP95 = results.small.p95 || 0;
    const largeP95 = results.large.p95 || 0;
    headline = `${target.name}: small=${smallP95.toFixed(1)}ms, large=${largeP95.toFixed(1)}ms p95`;
  }

  summary += `  HEADLINE: ${headline}\n${'='.repeat(80)}\n`;

  console.log(summary);

  const jsonResults = {
    test_name: 'payload_size_matrix',
    target: target.id,
    target_name: target.name,
    dimension: 'payload_size',
    timestamp: new Date().toISOString(),
    config: {
      mode: MODE,
      distribution: MODE === 'mixed' ? DISTRIBUTION : null,
      sizes: MODE === 'isolated' ? (SIZE === 'all' ? ['small', 'medium', 'large'] : [SIZE]) : null,
      target_rps: RPS,
      duration: DURATION,
    },
    results: results,
    summary: {
      total_requests: total,
      achieved_rps: Math.round(total / durationSec),
      headline: headline,
    },
  };

  return {
    stdout: summary,
    [`results/payload_size_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
