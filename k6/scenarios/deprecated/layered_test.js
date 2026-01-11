/**
 * Layered Test - Test VidaiServer feature layers
 * Purpose: Measure overhead of each feature layer
 *
 * Usage:
 *   k6 run -e LAYER=1 k6/scenarios/layered_test.js
 *   k6 run -e LAYER=2 k6/scenarios/layered_test.js
 *   k6 run -e LAYER=3 k6/scenarios/layered_test.js
 *
 * Layers:
 *   1 = Base (routing only, SQLite, no guardrails)
 *   2 = Guardrails (+ regex guardrails)
 *   3 = Enterprise (+ PostgreSQL telemetry + request logging)
 */

import http from 'k6/http';
import { check } from 'k6';
import { errorRate, proxyLatency, generateSummary, generateJsonResults } from '../utils/metrics.js';
import { modelByIteration } from '../utils/payloads.js';

// Configuration
const API_KEY = __ENV.API_KEY || 'sk-test-key';
const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const LAYER = __ENV.LAYER || '1';
const PROFILE = __ENV.PROFILE || 'clean';

const LAYER_NAMES = {
  '1': 'Base (Routing only)',
  '2': 'Guardrails (+ Regex)',
  '3': 'Enterprise (+ PostgreSQL + Logging)',
};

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
      'Authorization': `Bearer ${API_KEY}`,
    },
    tags: { test: 'layered', layer: LAYER, model: model },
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
  const layerName = LAYER_NAMES[LAYER] || `Layer ${LAYER}`;
  const summary = generateSummary(data, `VIDAISERVER LAYER ${LAYER}: ${layerName}`, LAYER);
  const jsonResults = generateJsonResults(data, 'layered_test', LAYER, {
    base_url: BASE_URL,
    layer: LAYER,
    layer_name: layerName,
    profile: PROFILE,
  });

  console.log(summary);

  return {
    stdout: summary,
    [`results/layer${LAYER}_results.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
