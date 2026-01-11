/**
 * Payload Size Test
 * Purpose: Test performance across different payload sizes (context windows)
 *
 * Usage:
 *   k6 run -e SIZE=small k6/scenarios/payload_sizes.js
 *   k6 run -e SIZE=large k6/scenarios/payload_sizes.js
 *   k6 run -e SIZE=mix k6/scenarios/payload_sizes.js
 *   k6 run -e PROFILE=realistic -e SIZE=large k6/scenarios/payload_sizes.js
 */

import http from 'k6/http';
import { check } from 'k6';
import { errorRate, proxyLatency, generateSummary, generateJsonResults } from '../utils/metrics.js';
import { generatePayload, PAYLOAD_SIZES, randomSizePayload, modelByIteration } from '../utils/payloads.js';

// Configuration
const API_KEY = __ENV.API_KEY || 'sk-test-key';
const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const SIZE = __ENV.SIZE || 'small';  // tiny, small, medium, large, xlarge, max, mix
const PROFILE = __ENV.PROFILE || 'clean';

const SIZE_BYTES = PAYLOAD_SIZES[SIZE] || PAYLOAD_SIZES.small;

export const options = {
  scenarios: {
    // Lower RPS for larger payloads
    payload_test: {
      executor: 'ramping-arrival-rate',
      startRate: 100,
      timeUnit: '1s',
      stages: [
        { target: 1000, duration: '20s' },
        { target: 1000, duration: '30s' },
        { target: 2000, duration: '20s' },
        { target: 2000, duration: '30s' },
      ],
      preAllocatedVUs: 200,
      maxVUs: 1000,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<200'],  // Higher threshold for large payloads
  },
};

export default function () {
  const model = modelByIteration(__ITER);

  // Generate payload based on size config
  let payload;
  if (SIZE === 'mix') {
    payload = JSON.stringify(randomSizePayload(model));
  } else {
    payload = JSON.stringify(generatePayload(SIZE_BYTES, model));
  }

  const params = {
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${API_KEY}`,
    },
    tags: { test: 'payload_sizes', size: SIZE, model: model },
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

  const sizeDesc = SIZE === 'mix' ?
    'Mixed (50% small, 30% medium, 20% large)' :
    `${SIZE} (~${Math.round(SIZE_BYTES / 4)} tokens)`;

  const summary = `
======================================================================
  PAYLOAD SIZE TEST - ${sizeDesc}
======================================================================

  Size:             ${sizeDesc}
  Profile:          ${PROFILE}
  Payload Bytes:    ${SIZE === 'mix' ? 'variable' : SIZE_BYTES}

  Throughput:
    Total Requests: ${httpReqs.count || 0}
    Achieved RPS:   ${(httpReqs.rate || 0).toFixed(2)}/s

  Latency:
    Average:        ${(httpDuration.avg || 0).toFixed(2)}ms
    p95:            ${(httpDuration['p(95)'] || 0).toFixed(2)}ms
    p99:            ${(httpDuration['p(99)'] || 0).toFixed(2)}ms
    Max:            ${(httpDuration.max || 0).toFixed(2)}ms

  Error Rate:       ${((errors.rate || 0) * 100).toFixed(4)}%

======================================================================
`;

  const jsonResults = {
    test_name: 'payload_sizes',
    size: SIZE,
    size_bytes: SIZE === 'mix' ? 'variable' : SIZE_BYTES,
    approx_tokens: SIZE === 'mix' ? 'variable' : Math.round(SIZE_BYTES / 4),
    profile: PROFILE,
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
        rate: errors.rate || 0,
        count: Math.round((errors.rate || 0) * (httpReqs.count || 0)),
      },
    },
  };

  console.log(summary);

  return {
    stdout: summary,
    [`results/payload_${SIZE}_${PROFILE}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
