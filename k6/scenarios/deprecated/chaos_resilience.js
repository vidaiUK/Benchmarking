/**
 * Chaos Resilience Test
 * Purpose: Test gateway stability under error injection and latency jitter
 *
 * This test runs stepwise RPS with VidaiMock in chaos mode:
 * - 10% error rate (429, 500, 503)
 * - 0-2000ms latency jitter
 *
 * Measures how each gateway handles real-world degraded conditions.
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/chaos_resilience.js
 *   k6 run -e TARGET=litellm k6/scenarios/chaos_resilience.js
 *   k6 run -e TARGET=bifrost k6/scenarios/chaos_resilience.js
 *   k6 run -e TARGET=baseline k6/scenarios/chaos_resilience.js
 *
 * Environment variables:
 *   TARGET   - Gateway to test (vidai, litellm, bifrost, portkey, baseline)
 *   PLATFORM - mac or linux (for Portkey backend host)
 *   MAX_RPS  - Maximum RPS to test (default: 5000 - lower for chaos)
 *   STEP_DURATION - Duration per step in seconds (default: 30)
 *
 * IMPORTANT: Run ./scripts/switch_mock_profile.sh chaos before this test!
 */

import http from 'k6/http';
import { check } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

// Metrics
const stepLatency = new Trend('step_latency', true);
const stepSuccess = new Rate('step_success');
const backendErrors = new Counter('backend_errors');
const gatewayErrors = new Counter('gateway_errors');

// Configuration
const TARGET = __ENV.TARGET || 'vidai';
const PLATFORM = __ENV.PLATFORM || 'mac';
const MAX_RPS = parseInt(__ENV.MAX_RPS || '5000');  // Lower max for chaos
const STEP_DURATION = parseInt(__ENV.STEP_DURATION || '30');  // Longer steps for stability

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

// RPS steps - lower range for chaos testing
// We expect failures, so test lower RPS to find stability threshold
const RPS_STEPS = [100, 250, 500, 1000, 1500, 2000, 3000, 4000, 5000].filter(rps => rps <= MAX_RPS);

// Build scenarios dynamically - one scenario per RPS step
function buildScenarios() {
  const scenarios = {};
  let startTime = 0;

  // Warmup scenario (lower for chaos)
  scenarios['warmup'] = {
    executor: 'constant-arrival-rate',
    rate: 50,
    timeUnit: '1s',
    duration: '10s',
    preAllocatedVUs: 20,
    maxVUs: 50,
    startTime: `${startTime}s`,
    tags: { step: 'warmup', target_rps: '50' },
  };
  startTime += 10;

  // Each RPS step
  RPS_STEPS.forEach((rps, index) => {
    const name = `rps_${rps}`;
    scenarios[name] = {
      executor: 'constant-arrival-rate',
      rate: rps,
      timeUnit: '1s',
      duration: `${STEP_DURATION}s`,
      preAllocatedVUs: Math.ceil(rps * 0.5),  // Higher VU ratio for chaos (more pending requests)
      maxVUs: Math.ceil(rps * 2),
      startTime: `${startTime}s`,
      tags: { step: name, target_rps: String(rps) },
    };
    startTime += STEP_DURATION + 5;  // Longer recovery between steps
  });

  return scenarios;
}

export const options = {
  scenarios: buildScenarios(),
  thresholds: {
    // No strict thresholds - we're measuring resilience, not enforcing SLOs
    // Record everything for analysis
  },
  // Don't abort on errors - we expect errors in chaos mode
  noConnectionReuse: false,
};

const payload = JSON.stringify({
  model: 'gpt-4',
  messages: [
    { role: 'user', content: 'Hello, this is a chaos resilience test.' }
  ],
  max_tokens: 10,
});

export default function () {
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${target.key}`,
  };

  // Add custom headers for Portkey
  if (target.customHeaders) {
    Object.assign(headers, target.customHeaders);
  }

  const url = `${target.url}${target.path}`;
  const start = Date.now();
  const res = http.post(url, payload, { headers, timeout: '30s' });  // Longer timeout for chaos
  const duration = Date.now() - start;

  stepLatency.add(duration);

  // Categorize errors
  if (res.status >= 500 || res.status === 429) {
    // Backend-originated errors (passed through from VidaiMock)
    backendErrors.add(1);
  } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
    // Gateway-originated errors (auth failures, routing errors, etc.)
    gatewayErrors.add(1);
  }

  const success = check(res, {
    'status is 2xx': (r) => r.status >= 200 && r.status < 300,
  });

  stepSuccess.add(success);
}

export function handleSummary(data) {
  const httpReqs = data.metrics.http_reqs?.values || {};
  const httpDuration = data.metrics.http_req_duration?.values || {};
  const successRate = data.metrics.step_success?.values?.rate || 0;
  const backendErrs = data.metrics.backend_errors?.values?.count || 0;
  const gatewayErrs = data.metrics.gateway_errors?.values?.count || 0;
  const totalReqs = httpReqs.count || 1;

  // Calculate resilience metrics
  const expectedErrorRate = 0.10;  // Chaos profile has 10% errors
  const actualErrorRate = 1 - successRate;
  const errorAmplification = actualErrorRate / expectedErrorRate;

  // Resilience score
  let resilienceGrade;
  if (errorAmplification <= 1.2) {
    resilienceGrade = 'EXCELLENT';  // Gateway doesn't add errors
  } else if (errorAmplification <= 1.5) {
    resilienceGrade = 'GOOD';  // Minor error amplification
  } else if (errorAmplification <= 2.0) {
    resilienceGrade = 'ACCEPTABLE';  // Some error amplification
  } else {
    resilienceGrade = 'POOR';  // Significant error amplification
  }

  const summary = `
================================================================================
  CHAOS RESILIENCE TEST - ${target.name}
================================================================================

  Target:           ${target.name}
  Backend Profile:  CHAOS (10% errors, 0-2000ms jitter)
  RPS Steps:        ${RPS_STEPS.join(', ')}

  THROUGHPUT
  ----------
  Total Requests:   ${httpReqs.count || 0}
  Achieved RPS:     ${(httpReqs.rate || 0).toFixed(2)}/s

  LATENCY (includes backend jitter)
  ---------------------------------
  Average:          ${(httpDuration.avg || 0).toFixed(2)}ms
  p50:              ${(httpDuration['p(50)'] || 0).toFixed(2)}ms
  p95:              ${(httpDuration['p(95)'] || 0).toFixed(2)}ms
  p99:              ${(httpDuration['p(99)'] || 0).toFixed(2)}ms
  Max:              ${(httpDuration.max || 0).toFixed(2)}ms

  ERROR ANALYSIS
  --------------
  Success Rate:     ${(successRate * 100).toFixed(2)}%
  Expected Errors:  ~10% (from chaos profile)
  Actual Errors:    ${((1 - successRate) * 100).toFixed(2)}%

  Backend Errors:   ${backendErrs} (${((backendErrs / totalReqs) * 100).toFixed(2)}%)
  Gateway Errors:   ${gatewayErrs} (${((gatewayErrs / totalReqs) * 100).toFixed(2)}%)

  Error Amplification: ${errorAmplification.toFixed(2)}x
  Resilience Grade:    ${resilienceGrade}

  INTERPRETATION
  --------------
  - Error Amplification <1.2x = Gateway handles errors well
  - Error Amplification >2.0x = Gateway is adding its own errors
  - High gateway errors = Gateway struggling (not backend issues)

================================================================================
`;

  const jsonResults = {
    test_name: 'chaos_resilience',
    target: TARGET,
    target_name: target.name,
    profile: 'chaos',
    timestamp: new Date().toISOString(),
    rps_steps: RPS_STEPS,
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
        success_rate: successRate,
        expected_error_rate: expectedErrorRate,
        actual_error_rate: 1 - successRate,
        backend_errors: backendErrs,
        gateway_errors: gatewayErrs,
        error_amplification: errorAmplification,
      },
      resilience: {
        grade: resilienceGrade,
        amplification: errorAmplification,
      },
    },
  };

  console.log(summary);

  return {
    stdout: summary,
    [`results/chaos_${TARGET}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
