/**
 * Baseline Direct Test - VidaiMock only (no gateway)
 * Purpose: Establish theoretical maximum throughput
 *
 * Usage:
 *   k6 run k6/scenarios/baseline_direct.js
 *   k6 run -e MOCK_URL=http://localhost:8100 k6/scenarios/baseline_direct.js
 */

import http from 'k6/http';
import { check } from 'k6';
import { errorRate, proxyLatency, generateSummary, generateJsonResults } from '../utils/metrics.js';
import { PAYLOADS, modelByIteration } from '../utils/payloads.js';

// Configuration
const MOCK_URL = __ENV.MOCK_URL || 'http://127.0.0.1:8100';
const PROFILE = __ENV.PROFILE || 'clean';

export const options = {
  scenarios: {
    // Warmup phase
    warmup: {
      executor: 'constant-arrival-rate',
      rate: 1000,
      timeUnit: '1s',
      duration: '10s',
      preAllocatedVUs: 200,
      maxVUs: 500,
      startTime: '0s',
    },
    // Ramp to 5K RPS
    ramp_5k: {
      executor: 'constant-arrival-rate',
      rate: 5000,
      timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 800,
      maxVUs: 1500,
      startTime: '10s',
    },
    // Ramp to 10K RPS
    ramp_10k: {
      executor: 'constant-arrival-rate',
      rate: 10000,
      timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 1500,
      maxVUs: 3000,
      startTime: '25s',
    },
    // Push to 15K RPS
    ramp_15k: {
      executor: 'constant-arrival-rate',
      rate: 15000,
      timeUnit: '1s',
      duration: '20s',
      preAllocatedVUs: 2500,
      maxVUs: 5000,
      startTime: '40s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],  // <1% errors
    http_req_duration: ['p(95)<50'], // p95 < 50ms
  },
};

export default function () {
  const model = modelByIteration(__ITER);
  const payload = JSON.stringify({
    model: model,
    messages: [{ role: 'user', content: 'Hi' }],
    max_tokens: 5,
  });

  const params = {
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer mock-key',
    },
    tags: { test: 'baseline_direct', model: model },
  };

  const start = Date.now();
  const res = http.post(`${MOCK_URL}/v1/chat/completions`, payload, params);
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
  const summary = generateSummary(data, 'BASELINE DIRECT (VidaiMock only)', PROFILE);
  const jsonResults = generateJsonResults(data, 'baseline_direct', 'baseline', {
    mock_url: MOCK_URL,
    profile: PROFILE,
  });

  console.log(summary);

  return {
    stdout: summary,
    'results/baseline_direct.json': JSON.stringify(jsonResults, null, 2),
  };
}
