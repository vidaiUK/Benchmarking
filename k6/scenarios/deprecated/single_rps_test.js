/**
 * Single RPS Test - Run ONE RPS level and get accurate metrics
 *
 * This is called by the stepwise runner script for each RPS level.
 * By running separate k6 processes, we get TRUE per-step metrics.
 *
 * Usage:
 *   k6 run -e TARGET=vidai -e RPS=1000 k6/scenarios/single_rps_test.js
 *   k6 run -e TARGET=litellm -e RPS=5000 k6/scenarios/single_rps_test.js
 *
 * Environment variables:
 *   TARGET       - Gateway to test (vidai, litellm, bifrost, portkey, baseline)
 *   RPS          - Target RPS for this test (required)
 *   DURATION     - Test duration in seconds (default: 20)
 *   PLATFORM     - mac or linux (for Portkey)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const errorRate = new Rate('errors');
const latencyTrend = new Trend('latency', true);

// Configuration
const TARGET = __ENV.TARGET || 'vidai';
const RPS = parseInt(__ENV.RPS || '1000');
const DURATION = parseInt(__ENV.DURATION || '20');
const PLATFORM = __ENV.PLATFORM || 'mac';

// Portkey backend host differs by platform
const PORTKEY_BACKEND_HOST = PLATFORM === 'linux' ? 'localhost' : 'host.docker.internal';

const TARGETS = {
  vidai: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer',
  },
  litellm: {
    url: 'http://127.0.0.1:4000',
    path: '/v1/chat/completions',
    key: 'sk-litellm-bench',
    name: 'LiteLLM',
  },
  bifrost: {
    url: 'http://127.0.0.1:8080',
    path: '/openai/v1/chat/completions',
    key: 'mock-key',
    name: 'Bifrost',
  },
  portkey: {
    url: 'http://127.0.0.1:8787',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Portkey',
    customHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${PORTKEY_BACKEND_HOST}:8100/v1`,
    },
  },
  baseline: {
    url: 'http://127.0.0.1:8100',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Baseline (VidaiMock)',
  },
};

const target = TARGETS[TARGET] || TARGETS.vidai;

// VU allocation based on target RPS
// Rule: 1 VU can handle ~5-10 RPS for fast endpoints
const preAllocatedVUs = Math.min(Math.ceil(RPS / 5), 2500);
const maxVUs = Math.min(Math.ceil(RPS / 3), 5000);

export const options = {
  scenarios: {
    constant_load: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: `${DURATION}s`,
      preAllocatedVUs: preAllocatedVUs,
      maxVUs: maxVUs,
    },
  },
  // No thresholds - we report all metrics
};

export function setup() {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  SINGLE RPS TEST - ${target.name} @ ${RPS} RPS`);
  console.log(`${'='.repeat(60)}`);
  console.log(`  Target:     ${target.name}`);
  console.log(`  URL:        ${target.url}${target.path}`);
  console.log(`  Target RPS: ${RPS}`);
  console.log(`  Duration:   ${DURATION}s`);
  console.log(`  VUs:        ${preAllocatedVUs} pre-allocated, ${maxVUs} max`);
  console.log(`${'='.repeat(60)}\n`);

  return { startTime: Date.now() };
}

export default function () {
  const payload = JSON.stringify({
    model: 'gpt-4',
    messages: [{ role: 'user', content: 'Hi' }],
    max_tokens: 5,
  });

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${target.key}`,
  };

  if (target.customHeaders) {
    Object.assign(headers, target.customHeaders);
  }

  const params = {
    headers: headers,
    tags: { target: TARGET, rps: String(RPS) },
  };

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, params);
  const duration = Date.now() - start;

  latencyTrend.add(duration);

  const success = check(res, {
    'status is 200': (r) => r.status === 200,
    'has choices': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.choices && body.choices.length > 0;
      } catch {
        return false;
      }
    },
  });

  errorRate.add(!success);
}

export function handleSummary(data) {
  const httpReqs = data.metrics.http_reqs?.values || {};
  const httpDuration = data.metrics.http_req_duration?.values || {};
  const errors = data.metrics.errors?.values || {};

  const totalRequests = httpReqs.count || 0;
  const achievedRPS = httpReqs.rate || 0;
  const errorRateValue = errors.rate || 0;
  const successfulRPS = achievedRPS * (1 - errorRateValue);

  // Latency metrics
  const p50 = httpDuration['p(50)'] || 0;
  const p90 = httpDuration['p(90)'] || 0;
  const p95 = httpDuration['p(95)'] || 0;
  const p99 = httpDuration['p(99)'] || 0;
  const avg = httpDuration.avg || 0;
  const max = httpDuration.max || 0;

  // Stability criteria
  const stable = errorRateValue < 0.05;  // <5% errors
  const latencyOk = p95 < 50;            // p95 < 50ms
  const latencyReliable = errorRateValue < 0.10;  // <10% errors for reliable latency

  // Status
  let status;
  if (stable && latencyOk) {
    status = 'STABLE';
  } else if (stable) {
    status = 'HIGH_LATENCY';
  } else if (errorRateValue < 0.20) {
    status = 'DEGRADED';
  } else {
    status = 'FAILING';
  }

  const summary = `
${'='.repeat(70)}
  ${target.name} @ ${RPS} RPS - ${status}
${'='.repeat(70)}

  Target RPS:       ${RPS}
  Achieved RPS:     ${achievedRPS.toFixed(0)} (${((achievedRPS / RPS) * 100).toFixed(1)}% of target)
  Successful RPS:   ${successfulRPS.toFixed(0)}

  Error Rate:       ${(errorRateValue * 100).toFixed(2)}%
  Total Requests:   ${totalRequests}
  Failed Requests:  ${Math.round(totalRequests * errorRateValue)}

  Latency${latencyReliable ? '' : ' (UNRELIABLE - high errors)'}:
    Average:        ${avg.toFixed(2)}ms
    Median (p50):   ${p50.toFixed(2)}ms
    p90:            ${p90.toFixed(2)}ms
    p95:            ${p95.toFixed(2)}ms
    p99:            ${p99.toFixed(2)}ms
    Max:            ${max.toFixed(2)}ms

  Status:           ${status}
    - Errors < 5%:  ${stable ? 'PASS' : 'FAIL'}
    - p95 < 50ms:   ${latencyOk ? 'PASS' : 'FAIL'}

${'='.repeat(70)}
`;

  console.log(summary);

  // JSON output - this is what the runner script will parse
  const jsonResults = {
    target: TARGET,
    target_name: target.name,
    target_rps: RPS,
    achieved_rps: Math.round(achievedRPS),
    successful_rps: Math.round(successfulRPS),
    error_rate: errorRateValue,
    error_count: Math.round(totalRequests * errorRateValue),
    total_requests: totalRequests,
    p50_ms: p50,
    p90_ms: p90,
    p95_ms: p95,
    p99_ms: p99,
    avg_ms: avg,
    max_ms: max,
    stable: stable,
    latency_ok: latencyOk,
    latency_reliable: latencyReliable,
    status: status,
    timestamp: new Date().toISOString(),
  };

  return {
    stdout: summary,
    [`results/step_${TARGET}_${RPS}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
