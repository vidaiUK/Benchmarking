/**
 * Single RPS Probe - Used by binary search wrapper
 * Tests a single RPS level and reports p95 latency
 *
 * Usage:
 *   k6 run -e TARGET=vidai -e RPS=5000 -e DURATION=15 single_rps_probe.js
 */

import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'vidai';
const PLATFORM = __ENV.PLATFORM || 'mac';
const HOST = __ENV.HOST || '127.0.0.1';  // Override for remote machines
const RPS = parseInt(__ENV.RPS || '1000');
const DURATION = parseInt(__ENV.DURATION || '15');

// Portkey backend host differs by platform
const PORTKEY_BACKEND_HOST = PLATFORM === 'linux' ? HOST : 'host.docker.internal';

const TARGETS = {
  vidai: {
    url: `http://${HOST}:3000`,
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer',
  },
  litellm: {
    url: `http://${HOST}:4000`,
    path: '/v1/chat/completions',
    key: 'sk-litellm-bench',
    name: 'LiteLLM',
  },
  bifrost: {
    url: `http://${HOST}:8080`,
    path: '/openai/v1/chat/completions',
    key: 'mock-key',
    name: 'Bifrost',
  },
  portkey: {
    url: `http://${HOST}:8787`,
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Portkey',
    extraHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${PORTKEY_BACKEND_HOST}:8100`,
    },
  },
  baseline: {
    url: `http://${HOST}:8100`,
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Baseline (VidaiMock)',
  },
};

const target = TARGETS[TARGET] || TARGETS.vidai;

// Calculate VUs needed: assume avg response time ~5ms, so 1 VU = 200 RPS
// Be conservative to avoid CPU contention with server on same machine
const NEEDED_VUS = Math.ceil(RPS / 200);

// Calculate gradual ramp stages to avoid CPU spikes
// Ramp in ~4 steps, each doubling, then hold
function buildStages() {
  const stages = [];
  const rampTime = 5;  // Total ramp time in seconds

  // Start at 10% of target, ramp through intermediate steps
  const steps = [0.1, 0.25, 0.5, 0.75, 1.0];
  const stepDuration = Math.ceil(rampTime / steps.length);

  for (const pct of steps) {
    stages.push({ target: Math.ceil(RPS * pct), duration: `${stepDuration}s` });
  }

  // Hold at target for measurement
  stages.push({ target: RPS, duration: `${DURATION}s` });

  return stages;
}

export const options = {
  scenarios: {
    probe: {
      executor: 'ramping-arrival-rate',
      startRate: Math.max(Math.ceil(RPS * 0.05), 50),  // Start at 5% of target
      timeUnit: '1s',
      preAllocatedVUs: Math.max(NEEDED_VUS, 20),
      maxVUs: Math.max(NEEDED_VUS * 2, 100),
      stages: buildStages(),
    },
  },
  thresholds: {
    'http_req_failed': ['rate<1'],
  },
};

const payload = JSON.stringify({
  model: 'gpt-4',
  messages: [{ role: 'user', content: 'test' }],
  max_tokens: 5,
});

const headers = {
  'Content-Type': 'application/json',
  'Authorization': `Bearer ${target.key}`,
  ...target.extraHeaders,
};

export default function () {
  const res = http.post(`${target.url}${target.path}`, payload, { headers });
  check(res, { 'status is 200': (r) => r.status === 200 });
}

export function handleSummary(data) {
  const httpDuration = data.metrics.http_req_duration?.values || {};
  const httpFailed = data.metrics.http_req_failed?.values || {};

  const result = {
    target: TARGET,
    rps: RPS,
    p95_ms: httpDuration['p(95)'] || 0,
    p99_ms: httpDuration['p(99)'] || 0,
    avg_ms: httpDuration.avg || 0,
    error_rate: httpFailed.rate || 0,
  };

  // Output JSON to stdout for wrapper to parse
  return {
    stdout: JSON.stringify(result),
  };
}
