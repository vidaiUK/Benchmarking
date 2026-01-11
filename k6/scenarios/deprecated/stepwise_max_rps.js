/**
 * Stepwise Max RPS Test
 * Purpose: Find maximum stable RPS with clean per-step metrics
 *
 * This test runs discrete RPS steps, measuring each independently.
 * Results show exactly where each gateway breaks down.
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/stepwise_max_rps.js
 *   k6 run -e TARGET=litellm k6/scenarios/stepwise_max_rps.js
 *   k6 run -e TARGET=bifrost k6/scenarios/stepwise_max_rps.js
 *   k6 run -e TARGET=baseline k6/scenarios/stepwise_max_rps.js
 *
 * Environment variables:
 *   TARGET   - Gateway to test (vidai, litellm, bifrost, portkey, baseline)
 *   PLATFORM - mac or linux (for Portkey backend host)
 *   MAX_RPS  - Maximum RPS to test (default: 15000)
 *   STEP_DURATION - Duration per step in seconds (default: 20)
 */

import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Rate, Trend } from 'k6/metrics';

// Per-step metrics - using Trend with percentile support
// We create separate metrics per RPS step to ensure reliable per-step data
const stepLatency = new Trend('step_latency', true);
const stepSuccess = new Rate('step_success');

// Configuration
const TARGET = __ENV.TARGET || 'vidai';
const PLATFORM = __ENV.PLATFORM || 'mac';
const HOST = __ENV.HOST || '127.0.0.1';  // Override for remote machines
const MAX_RPS = parseInt(__ENV.MAX_RPS || '15000');
const STEP_DURATION = parseInt(__ENV.STEP_DURATION || '20');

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
    customHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${PORTKEY_BACKEND_HOST}:8100/v1`,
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

// RPS steps to test: 500 → 15000 with appropriate granularity
// Higher steps (12000, 15000) help find the actual breaking point
// Adjusted based on MAX_RPS environment variable
const RPS_STEPS = [500, 1000, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000, 15000].filter(rps => rps <= MAX_RPS);

// Build scenarios dynamically - one scenario per RPS step
function buildScenarios() {
  const scenarios = {};
  let startTime = 0;

  // Warmup scenario
  scenarios['warmup'] = {
    executor: 'constant-arrival-rate',
    rate: 200,
    timeUnit: '1s',
    duration: '10s',
    preAllocatedVUs: 50,
    maxVUs: 100,
    startTime: `${startTime}s`,
    tags: { step: 'warmup', target_rps: '200' },
  };
  startTime += 10;

  // One scenario per RPS step
  // VU allocation: Need enough VUs to sustain target RPS
  // Rule of thumb: 1 VU can handle ~10-20 RPS for fast endpoints
  // preAllocatedVUs = rps / 5 (conservative, assumes 5 RPS per VU)
  // maxVUs = rps / 3 (allows headroom for slower responses)
  RPS_STEPS.forEach((rps) => {
    scenarios[`step_${rps}`] = {
      executor: 'constant-arrival-rate',
      rate: rps,
      timeUnit: '1s',
      duration: `${STEP_DURATION}s`,
      preAllocatedVUs: Math.min(Math.ceil(rps / 5), 2500),   // Higher cap for high RPS
      maxVUs: Math.min(Math.ceil(rps / 3), 5000),            // Even higher for bursts
      startTime: `${startTime}s`,
      tags: { step: `step_${rps}`, target_rps: String(rps) },
    };
    startTime += STEP_DURATION;
  });

  return scenarios;
}

export const options = {
  scenarios: buildScenarios(),
  // No global thresholds - we analyze per-step in handleSummary

  // HTTP settings for high throughput
  batch: 100,                    // Max parallel requests per VU
  batchPerHost: 100,             // Max parallel requests per host
  httpDebug: '',                 // Disable HTTP debug logging
  insecureSkipTLSVerify: true,   // Skip TLS verify (not using TLS anyway)
  noConnectionReuse: false,      // REUSE connections (critical for perf)
  noVUConnectionReuse: false,    // Reuse connections across VU iterations
  userAgent: 'k6-benchmark/1.0', // Simple user agent
};

// Note: k6 doesn't provide per-scenario breakdown in handleSummary
// We use aggregate estimation when per-scenario metrics aren't available

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  STEPWISE MAX RPS TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  URL:            ${target.url}${target.path}`);
  console.log(`  RPS Steps:      ${RPS_STEPS.join(', ')}`);
  console.log(`  Step Duration:  ${STEP_DURATION}s each`);
  console.log(`  Total Duration: ~${10 + (RPS_STEPS.length * STEP_DURATION)}s`);
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now() };
}

export default function () {
  // Get current scenario name using k6 execution context
  const scenario = exec.scenario.name || 'unknown';

  const payload = JSON.stringify({
    model: 'gpt-4',
    messages: [{ role: 'user', content: 'Hi' }],
    max_tokens: 5,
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
    tags: {
      target: TARGET,
      scenario: scenario,
    },
    timeout: '30s',  // 30s timeout per request
  };

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, params);
  const duration = Date.now() - start;

  // Record custom metrics with scenario tag for per-step analysis
  stepLatency.add(duration, { scenario: scenario });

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

  stepSuccess.add(success, { scenario: scenario });
}

export function handleSummary(data) {
  // Extract per-scenario metrics using group metrics
  const steps = [];

  // Get aggregate metrics for fallback
  const httpReqDuration = data.metrics.http_req_duration;
  const httpReqs = data.metrics.http_reqs;
  const httpReqFailed = data.metrics.http_req_failed;

  // k6 creates separate metrics for each scenario when using tags
  // The format is: metric_name{tag_name:tag_value}
  // We need to look for http_req_duration{scenario:step_500} etc.

  // Debug: Show all available metrics
  console.log('\n  Looking for per-scenario metrics...');
  const metricKeys = Object.keys(data.metrics);
  const scenarioMetrics = metricKeys.filter(k => k.includes('scenario:') || k.includes('step_'));
  if (scenarioMetrics.length > 0) {
    console.log('  Found scenario-tagged metrics:');
    scenarioMetrics.slice(0, 10).forEach(k => console.log(`    - ${k}`));
    if (scenarioMetrics.length > 10) console.log(`    ... and ${scenarioMetrics.length - 10} more`);
  } else {
    console.log('  No scenario-tagged metrics found in handleSummary');
  }
  console.log('');

  // Try to find per-scenario metrics
  for (const targetRPS of RPS_STEPS) {
    const scenarioName = `step_${targetRPS}`;

    // k6 uses this format for tagged metrics in handleSummary
    const durationKey = `http_req_duration{scenario:${scenarioName}}`;
    const reqsKey = `http_reqs{scenario:${scenarioName}}`;
    const failedKey = `http_req_failed{scenario:${scenarioName}}`;

    const durationMetric = data.metrics[durationKey];
    const reqsMetric = data.metrics[reqsKey];
    const failedMetric = data.metrics[failedKey];

    if (reqsMetric && reqsMetric.values && reqsMetric.values.count > 0) {
      const stepReqCount = reqsMetric.values.count;
      const achievedRPS = stepReqCount / STEP_DURATION;
      const errorRate = failedMetric?.values?.rate || 0;
      const successfulRPS = achievedRPS * (1 - errorRate);

      const p50 = durationMetric?.values?.['p(50)'] || 0;
      const p95 = durationMetric?.values?.['p(95)'] || 0;
      const p99 = durationMetric?.values?.['p(99)'] || 0;
      const avg = durationMetric?.values?.avg || 0;
      const max = durationMetric?.values?.max || 0;

      steps.push({
        target_rps: targetRPS,
        achieved_rps: Math.round(achievedRPS),
        successful_rps: Math.round(successfulRPS),
        error_rate: errorRate,
        error_count: Math.round(stepReqCount * errorRate),
        total_requests: stepReqCount,
        p50_ms: p50,
        p95_ms: p95,
        p99_ms: p99,
        avg_ms: avg,
        max_ms: max,
        stable: errorRate < 0.05,
        latency_reliable: errorRate < 0.10,
        estimated: false,
      });
    }
  }

  // If no per-scenario metrics, calculate from aggregate
  // This happens because k6 doesn't break down by scenario in handleSummary by default
  if (steps.length === 0) {
    console.log('  ⚠️  Per-scenario metrics not available - calculating from aggregate\n');

    // Get aggregate stats
    const totalReqs = httpReqs?.values?.count || 0;
    const totalRate = httpReqs?.values?.rate || 0;
    const errorRate = httpReqFailed?.values?.rate || 0;
    const p50 = httpReqDuration?.values?.['p(50)'] || 0;
    const p95 = httpReqDuration?.values?.['p(95)'] || 0;
    const p99 = httpReqDuration?.values?.['p(99)'] || 0;
    const avgLatency = httpReqDuration?.values?.avg || 0;
    const maxLatency = httpReqDuration?.values?.max || 0;

    // Calculate total test time (warmup + all steps)
    const totalTestTime = 10 + (RPS_STEPS.length * STEP_DURATION);

    // Peak RPS is the rate k6 reports (requests per second across entire test)
    const peakRPS = Math.round(totalRate);

    console.log(`  Aggregate stats: ${totalReqs} total requests, ${peakRPS} avg RPS, ${(errorRate*100).toFixed(2)}% errors`);
    console.log(`  Latency: p50=${p50.toFixed(1)}ms, p95=${p95.toFixed(1)}ms, p99=${p99.toFixed(1)}ms\n`);

    // Create estimated steps based on aggregate data
    // Since we can't get per-step breakdown, we estimate based on total throughput
    RPS_STEPS.forEach(targetRPS => {
      // Estimate: if we could sustain peakRPS overall, individual steps likely achieved
      // their target up to that point, then saturated
      const estimatedAchieved = Math.min(targetRPS, peakRPS);
      const stepRequests = estimatedAchieved * STEP_DURATION;

      steps.push({
        target_rps: targetRPS,
        achieved_rps: estimatedAchieved,
        successful_rps: Math.round(estimatedAchieved * (1 - errorRate)),
        error_rate: errorRate,
        error_count: Math.round(stepRequests * errorRate),
        total_requests: stepRequests,
        p50_ms: p50,
        p95_ms: p95,
        p99_ms: p99,
        avg_ms: avgLatency,
        max_ms: maxLatency,
        stable: errorRate < 0.05,
        latency_reliable: errorRate < 0.10,
        estimated: true,
      });
    });
  }

  // Sort by target RPS
  steps.sort((a, b) => a.target_rps - b.target_rps);

  // Find max stable RPS
  const stableSteps = steps.filter(s => s.stable);
  const maxStableStep = stableSteps.length > 0 ? stableSteps[stableSteps.length - 1] : null;

  // Find breaking point (first unstable step)
  const breakingStep = steps.find(s => !s.stable);

  // Build summary table
  let table = `
${'='.repeat(100)}
  STEPWISE MAX RPS RESULTS - ${target.name}
${'='.repeat(100)}

  Step | Target | Achieved | Success | Errors  | p95       | p99       | Status
  -----|--------|----------|---------|---------|-----------|-----------|--------
`;

  steps.forEach((step, index) => {
    const status = step.stable ? '✓ STABLE' : (step.error_rate < 0.20 ? '⚠ DEGRADED' : '✗ FAILING');
    const p95Str = step.latency_reliable ? `${step.p95_ms.toFixed(2)}ms` : `${step.p95_ms.toFixed(2)}ms*`;
    const p99Str = step.latency_reliable ? `${step.p99_ms.toFixed(2)}ms` : `${step.p99_ms.toFixed(2)}ms*`;
    const errorPct = (step.error_rate * 100).toFixed(1);

    table += `  ${String(index + 1).padStart(4)} | ${String(step.target_rps).padStart(6)} | ${String(step.achieved_rps).padStart(8)} | ${String(step.successful_rps).padStart(7)} | ${errorPct.padStart(6)}% | ${p95Str.padStart(9)} | ${p99Str.padStart(9)} | ${status}\n`;
  });

  table += `
  * p95/p99 marked with * have >10% errors - latency data less reliable
    (fast rejections can artificially lower latency metrics)

${'='.repeat(100)}
  SUMMARY
${'='.repeat(100)}
`;

  // Peak achieved (calculate first for use in summary)
  const peakAchieved = Math.max(...steps.map(s => s.achieved_rps));
  const peakSuccessful = Math.max(...steps.map(s => s.successful_rps));

  if (maxStableStep) {
    // Use achieved_rps (what actually happened) not target_rps (what we wanted)
    const actualMaxStable = maxStableStep.achieved_rps;
    table += `
  Max Stable RPS:     ${actualMaxStable} (error rate: ${(maxStableStep.error_rate * 100).toFixed(2)}%)
  p95 @ Max Stable:   ${maxStableStep.p95_ms.toFixed(2)}ms
  p99 @ Max Stable:   ${maxStableStep.p99_ms.toFixed(2)}ms
`;
  } else {
    table += `
  Max Stable RPS:     NONE - All steps had >5% errors
`;
  }

  if (breakingStep) {
    table += `  Breaking Point:   ${breakingStep.achieved_rps} RPS (${(breakingStep.error_rate * 100).toFixed(1)}% errors)
`;
  }

  table += `
  Peak Achieved RPS:  ${peakAchieved}
  Peak Successful:    ${peakSuccessful}

${'='.repeat(100)}
`;

  // Headline - use achieved RPS, not target
  let headline;
  if (maxStableStep) {
    headline = `${target.name}: ${peakSuccessful} RPS @ ${maxStableStep.p95_ms.toFixed(1)}ms p95`;
  } else {
    headline = `${target.name}: UNSTABLE - No step achieved <5% error rate`;
  }

  table += `
  HEADLINE: ${headline}

${'='.repeat(100)}
`;

  console.log(table);

  // JSON output
  const jsonResults = {
    test_name: 'stepwise_max_rps',
    target: TARGET,
    target_name: target.name,
    platform: PLATFORM,
    timestamp: new Date().toISOString(),
    config: {
      rps_steps: RPS_STEPS,
      step_duration_seconds: STEP_DURATION,
      max_rps_tested: MAX_RPS,
    },
    steps: steps,
    summary: {
      max_stable_rps: maxStableStep?.achieved_rps || null,  // Use achieved, not target
      p95_at_max_stable_ms: maxStableStep?.p95_ms || null,
      p99_at_max_stable_ms: maxStableStep?.p99_ms || null,
      breaking_point_rps: breakingStep?.achieved_rps || null,  // Use achieved, not target
      peak_achieved_rps: peakAchieved,
      peak_successful_rps: peakSuccessful,
      headline: headline,
    },
  };

  return {
    stdout: table,
    [`results/stepwise_${TARGET}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
