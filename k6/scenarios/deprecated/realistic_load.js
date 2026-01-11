/**
 * Realistic Load Test
 * Purpose: Test under realistic production conditions with errors and latency
 *
 * Usage:
 *   k6 run -e PROFILE=realistic k6/scenarios/realistic_load.js
 *   k6 run -e PROFILE=degraded k6/scenarios/realistic_load.js
 *   k6 run -e PROFILE=chaos k6/scenarios/realistic_load.js
 */

import http from 'k6/http';
import { check } from 'k6';
import { errorRate, proxyLatency, generateSummary, generateJsonResults } from '../utils/metrics.js';
import { randomSizePayload, modelByIteration } from '../utils/payloads.js';

// Configuration
const API_KEY = __ENV.API_KEY || 'sk-test-key';
const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const PROFILE = __ENV.PROFILE || 'realistic';

const PROFILE_CONFIGS = {
  realistic: {
    name: 'Realistic (0.5% errors, 50-200ms latency)',
    expected_error_rate: 0.005,
    expected_latency_ms: 125,
  },
  degraded: {
    name: 'Degraded (5% errors, 100-500ms latency)',
    expected_error_rate: 0.05,
    expected_latency_ms: 300,
  },
  chaos: {
    name: 'Chaos (10% errors, 0-2000ms latency)',
    expected_error_rate: 0.10,
    expected_latency_ms: 500,
  },
};

const profileConfig = PROFILE_CONFIGS[PROFILE] || PROFILE_CONFIGS.realistic;

export const options = {
  scenarios: {
    // Warmup
    warmup: {
      executor: 'constant-arrival-rate',
      rate: 500,
      timeUnit: '1s',
      duration: '10s',
      preAllocatedVUs: 100,
      maxVUs: 300,
      startTime: '0s',
    },
    // Steady state
    steady: {
      executor: 'constant-arrival-rate',
      rate: 2000,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 400,
      maxVUs: 1000,
      startTime: '10s',
    },
    // Push higher
    push: {
      executor: 'constant-arrival-rate',
      rate: 4000,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 800,
      maxVUs: 2000,
      startTime: '70s',
    },
  },
  thresholds: {
    // More lenient thresholds for realistic conditions
    http_req_failed: [`rate<${profileConfig.expected_error_rate + 0.02}`],
    http_req_duration: [`p(95)<${profileConfig.expected_latency_ms * 3}`],
  },
};

export default function () {
  const model = modelByIteration(__ITER);
  const payload = JSON.stringify(randomSizePayload(model));

  const params = {
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${API_KEY}`,
    },
    tags: { test: 'realistic_load', profile: PROFILE, model: model },
  };

  const start = Date.now();
  const res = http.post(`${BASE_URL}/v1/chat/completions`, payload, params);
  const duration = Date.now() - start;

  proxyLatency.add(duration);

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

  const actualErrorRate = errors.rate || 0;
  const expectedErrorRate = profileConfig.expected_error_rate;

  // Calculate resilience: how well did we handle the injected errors?
  const resilienceScore = actualErrorRate <= expectedErrorRate * 1.5 ? 'GOOD' :
                         actualErrorRate <= expectedErrorRate * 2 ? 'ACCEPTABLE' : 'POOR';

  const summary = `
======================================================================
  REALISTIC LOAD TEST - ${profileConfig.name}
======================================================================

  Profile:          ${PROFILE}
  Description:      ${profileConfig.name}

  Throughput:
    Total Requests: ${httpReqs.count || 0}
    Achieved RPS:   ${(httpReqs.rate || 0).toFixed(2)}/s

  Latency:
    Average:        ${(httpDuration.avg || 0).toFixed(2)}ms
    p95:            ${(httpDuration['p(95)'] || 0).toFixed(2)}ms
    p99:            ${(httpDuration['p(99)'] || 0).toFixed(2)}ms
    Max:            ${(httpDuration.max || 0).toFixed(2)}ms

  Error Handling:
    Actual Rate:    ${(actualErrorRate * 100).toFixed(4)}%
    Expected Rate:  ${(expectedErrorRate * 100).toFixed(2)}%
    Resilience:     ${resilienceScore}

  Context:
    Failed:         ${Math.round(actualErrorRate * (httpReqs.count || 0))} / ${httpReqs.count || 0}

======================================================================
`;

  const jsonResults = {
    test_name: 'realistic_load',
    profile: PROFILE,
    profile_name: profileConfig.name,
    timestamp: new Date().toISOString(),
    metrics: {
      throughput: {
        total_requests: httpReqs.count || 0,
        rps: httpReqs.rate || 0,
      },
      latency: {
        avg_ms: httpDuration.avg || 0,
        p50_ms: httpDuration['p(50)'] || 0,
        p95_ms: httpDuration['p(95)'] || 0,
        p99_ms: httpDuration['p(99)'] || 0,
        max_ms: httpDuration.max || 0,
      },
      errors: {
        actual_rate: actualErrorRate,
        expected_rate: expectedErrorRate,
        count: Math.round(actualErrorRate * (httpReqs.count || 0)),
        total: httpReqs.count || 0,
        resilience_score: resilienceScore,
      },
    },
  };

  console.log(summary);

  return {
    stdout: summary,
    [`results/realistic_${PROFILE}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
