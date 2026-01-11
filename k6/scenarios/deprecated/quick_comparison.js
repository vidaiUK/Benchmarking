/**
 * Quick Comparison Test (~30 seconds per gateway)
 * Purpose: Fast sanity check for all gateways before full benchmark
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/quick_comparison.js
 *   k6 run -e TARGET=litellm k6/scenarios/quick_comparison.js
 *   k6 run -e TARGET=bifrost k6/scenarios/quick_comparison.js
 *   k6 run -e TARGET=portkey -e PLATFORM=mac k6/scenarios/quick_comparison.js
 *   k6 run -e TARGET=portkey -e PLATFORM=linux k6/scenarios/quick_comparison.js
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Counter, Rate } from 'k6/metrics';

// Custom metrics
const proxyLatency = new Trend('proxy_latency', true);
const errorRate = new Rate('errors');
const successCount = new Counter('successful_requests');

// Configuration
const TARGET = __ENV.TARGET || 'vidai';
const PLATFORM = __ENV.PLATFORM || 'mac';  // mac or linux

// Portkey needs to know the backend host
// Mac: host.docker.internal (Docker Desktop)
// Linux with host mode: localhost (containers share host network)
const PORTKEY_BACKEND_HOST = PLATFORM === 'linux' ? 'localhost' : 'host.docker.internal';

const TARGETS = {
  vidai: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer (Rust)',
  },
  litellm: {
    url: 'http://127.0.0.1:4000',
    path: '/v1/chat/completions',
    key: 'sk-litellm-bench',
    name: 'LiteLLM (Python)',
  },
  bifrost: {
    url: 'http://127.0.0.1:8080',
    path: '/openai/v1/chat/completions',  // Bifrost uses /openai prefix
    key: 'mock-key',
    name: 'Bifrost (Go)',
  },
  portkey: {
    url: 'http://127.0.0.1:8787',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Portkey (TypeScript)',
    customHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${PORTKEY_BACKEND_HOST}:8100/v1`,
    },
  },
};

const target = TARGETS[TARGET] || TARGETS.vidai;

export const options = {
  scenarios: {
    // Quick warmup (5s)
    warmup: {
      executor: 'constant-arrival-rate',
      rate: 100,
      timeUnit: '1s',
      duration: '5s',
      preAllocatedVUs: 50,
      maxVUs: 100,
      startTime: '0s',
    },
    // Main test - 1K RPS for 20s (achievable by all)
    main: {
      executor: 'constant-arrival-rate',
      rate: 1000,
      timeUnit: '1s',
      duration: '20s',
      preAllocatedVUs: 200,
      maxVUs: 500,
      startTime: '5s',
    },
    // Quick burst - 2K RPS for 5s
    burst: {
      executor: 'constant-arrival-rate',
      rate: 2000,
      timeUnit: '1s',
      duration: '5s',
      preAllocatedVUs: 400,
      maxVUs: 800,
      startTime: '25s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],  // <5% errors
    http_req_duration: ['p(95)<100'], // p95 < 100ms
  },
};

export default function () {
  const payload = JSON.stringify({
    model: 'gpt-4',
    messages: [{ role: 'user', content: 'Hello!' }],
    max_tokens: 10,
  });

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${target.key}`,
  };

  // Add custom headers (e.g., Portkey)
  if (target.customHeaders) {
    Object.assign(headers, target.customHeaders);
  }

  const params = {
    headers: headers,
    tags: { target: TARGET },
  };

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, params);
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

  if (success) {
    successCount.add(1);
  }
  errorRate.add(!success);
}

export function handleSummary(data) {
  const httpReqs = data.metrics.http_reqs?.values || {};
  const httpDuration = data.metrics.http_req_duration?.values || {};
  const errors = data.metrics.errors?.values || {};
  const proxyLat = data.metrics.proxy_latency?.values || {};

  const summary = `
======================================================================
  QUICK BENCHMARK - ${target.name}
======================================================================

  Throughput:
    Total Requests: ${httpReqs.count || 0}
    Achieved RPS:   ${(httpReqs.rate || 0).toFixed(2)}/s

  Latency:
    Average:        ${(httpDuration.avg || 0).toFixed(2)}ms
    Median (p50):   ${(httpDuration['p(50)'] || 0).toFixed(2)}ms
    p95:            ${(httpDuration['p(95)'] || 0).toFixed(2)}ms
    p99:            ${(httpDuration['p(99)'] || 0).toFixed(2)}ms

  Errors:
    Rate:           ${((errors.rate || 0) * 100).toFixed(4)}%
    Count:          ${Math.round((errors.rate || 0) * (httpReqs.count || 0))} / ${httpReqs.count || 0}

======================================================================
`;

  const jsonResults = {
    test_name: 'quick_comparison',
    target: TARGET,
    target_name: target.name,
    platform: PLATFORM,
    timestamp: new Date().toISOString(),
    duration_seconds: 30,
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
        rate: errors.rate || 0,
        count: Math.round((errors.rate || 0) * (httpReqs.count || 0)),
      },
    },
  };

  console.log(summary);

  return {
    stdout: summary,
    [`results/quick_${TARGET}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
