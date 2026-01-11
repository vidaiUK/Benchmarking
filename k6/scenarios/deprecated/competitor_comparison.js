/**
 * Competitor Comparison Test
 * Purpose: Compare VidaiServer vs LiteLLM vs Bifrost vs Portkey
 * All gateways route to the same VidaiMock backend
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/competitor_comparison.js
 *   k6 run -e TARGET=litellm k6/scenarios/competitor_comparison.js
 *   k6 run -e TARGET=bifrost k6/scenarios/competitor_comparison.js
 *   k6 run -e TARGET=portkey -e PLATFORM=mac k6/scenarios/competitor_comparison.js
 *   k6 run -e TARGET=portkey -e PLATFORM=linux k6/scenarios/competitor_comparison.js
 *   k6 run -e PROFILE=realistic -e TARGET=vidai k6/scenarios/competitor_comparison.js
 */

import http from 'k6/http';
import { check } from 'k6';
import { errorRate, proxyLatency, generateSummary, generateJsonResults } from '../utils/metrics.js';
import { modelByIteration } from '../utils/payloads.js';

// Configuration
const TARGET = __ENV.TARGET || 'vidai';
const PROFILE = __ENV.PROFILE || 'clean';  // clean, realistic, degraded, chaos
const PLATFORM = __ENV.PLATFORM || 'mac';  // mac or linux

// Portkey needs to know the backend host
// Mac: host.docker.internal (Docker Desktop)
// Linux with host mode: localhost (containers share host network)
const PORTKEY_BACKEND_HOST = PLATFORM === 'linux' ? 'localhost' : 'host.docker.internal';

const TARGETS = {
  vidai: {
    url: 'http://127.0.0.1:3000',
    key: 'sk-test-key',
    name: 'VidaiServer (Rust)',
  },
  litellm: {
    url: 'http://127.0.0.1:4000',
    key: 'sk-litellm-bench',
    name: 'LiteLLM (Python)',
  },
  bifrost: {
    url: 'http://127.0.0.1:8080',
    key: 'mock-key',
    name: 'Bifrost (Go)',
  },
  portkey: {
    url: 'http://127.0.0.1:8787',
    key: 'mock-key',
    name: 'Portkey (TypeScript)',
    // Portkey uses custom host header to route to VidaiMock
    customHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${PORTKEY_BACKEND_HOST}:8100`,
    },
  },
};

const target = TARGETS[TARGET] || TARGETS.vidai;

export const options = {
  scenarios: {
    // Warmup phase
    warmup: {
      executor: 'constant-arrival-rate',
      rate: 500,
      timeUnit: '1s',
      duration: '10s',
      preAllocatedVUs: 100,
      maxVUs: 300,
      startTime: '0s',
    },
    // Steady state - 2K RPS (achievable by all)
    steady_2k: {
      executor: 'constant-arrival-rate',
      rate: 2000,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 400,
      maxVUs: 800,
      startTime: '10s',
    },
    // Push to 5K RPS
    push_5k: {
      executor: 'constant-arrival-rate',
      rate: 5000,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 800,
      maxVUs: 1500,
      startTime: '40s',
    },
    // Push to 8K RPS (may exceed some gateways)
    push_8k: {
      executor: 'constant-arrival-rate',
      rate: 8000,
      timeUnit: '1s',
      duration: '30s',
      preAllocatedVUs: 1200,
      maxVUs: 2500,
      startTime: '70s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],  // <5% errors (more lenient for comparison)
    http_req_duration: ['p(95)<100'], // p95 < 100ms
  },
};

export default function () {
  const model = modelByIteration(__ITER);
  const payload = JSON.stringify({
    model: model,
    messages: [{ role: 'user', content: 'Hello, how are you?' }],
    max_tokens: 10,
  });

  // Build headers - include custom headers for Portkey
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${target.key}`,
  };

  // Add any custom headers (e.g., Portkey's x-portkey-custom-host)
  if (target.customHeaders) {
    Object.assign(headers, target.customHeaders);
  }

  const params = {
    headers: headers,
    tags: { target: TARGET, profile: PROFILE, model: model },
  };

  const start = Date.now();
  const res = http.post(`${target.url}/v1/chat/completions`, payload, params);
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
  const proxyLat = data.metrics.proxy_latency?.values || {};

  const summary = `
======================================================================
  COMPETITOR COMPARISON - ${target.name}
======================================================================

  Gateway:          ${target.name}
  Backend:          VidaiMock (${PROFILE} profile)
  Platform:         ${PLATFORM}

  Throughput:
    Total Requests: ${httpReqs.count || 0}
    Achieved RPS:   ${(httpReqs.rate || 0).toFixed(2)}/s

  Latency:
    Average:        ${(httpDuration.avg || 0).toFixed(2)}ms
    Median (p50):   ${(httpDuration['p(50)'] || 0).toFixed(2)}ms
    p90:            ${(httpDuration['p(90)'] || 0).toFixed(2)}ms
    p95:            ${(httpDuration['p(95)'] || 0).toFixed(2)}ms
    p99:            ${(httpDuration['p(99)'] || 0).toFixed(2)}ms
    Max:            ${(httpDuration.max || 0).toFixed(2)}ms

  Errors:
    Rate:           ${((errors.rate || 0) * 100).toFixed(4)}%
    Count:          ${Math.round((errors.rate || 0) * (httpReqs.count || 0))} / ${httpReqs.count || 0}

======================================================================
`;

  const jsonResults = {
    test_name: 'competitor_comparison',
    target: TARGET,
    target_name: target.name,
    profile: PROFILE,
    platform: PLATFORM,
    timestamp: new Date().toISOString(),
    metrics: {
      throughput: {
        total_requests: httpReqs.count || 0,
        rps: httpReqs.rate || 0,
      },
      latency: {
        avg_ms: httpDuration.avg || 0,
        p50_ms: httpDuration['p(50)'] || 0,
        p90_ms: httpDuration['p(90)'] || 0,
        p95_ms: httpDuration['p(95)'] || 0,
        p99_ms: httpDuration['p(99)'] || 0,
        max_ms: httpDuration.max || 0,
      },
      errors: {
        rate: errors.rate || 0,
        count: Math.round((errors.rate || 0) * (httpReqs.count || 0)),
        total: httpReqs.count || 0,
        context: `${Math.round((errors.rate || 0) * (httpReqs.count || 0))} failed / ${httpReqs.count || 0} total (${((errors.rate || 0) * 100).toFixed(4)}%)`,
      },
    },
  };

  console.log(summary);

  return {
    stdout: summary,
    [`results/competitor_${TARGET}_${PROFILE}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
