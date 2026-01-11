/**
 * Throughput Stepwise Test (Single-Machine Optimized)
 *
 * Tests pure proxy overhead by stepping through RPS levels.
 * VidaiMock responds instantly (no artificial latency) with small payloads.
 *
 * IMPORTANT: This test runs on a single machine where k6, proxies, and
 * VidaiMock compete for CPU. Settings are tuned to prevent k6 from
 * starving the systems under test.
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/throughput/stepwise.js
 *   k6 run -e TARGET=baseline k6/scenarios/throughput/stepwise.js
 *   k6 run -e TARGET=baseline -e MAX_RPS=5000 k6/scenarios/throughput/stepwise.js
 *
 * Environment:
 *   TARGET         - Gateway to test (baseline, vidai, litellm, bifrost, portkey)
 *   HOST           - Override host (default: 127.0.0.1)
 *   MAX_RPS        - Maximum RPS to test (default: 12000)
 *   STEP_DURATION  - Seconds per step (default: 15)
 *   PREFLIGHT      - Set to "1" to run preflight check only (1 request, log response)
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Rate, Trend, Counter } from 'k6/metrics';
import { getTarget } from '../../lib/config.js';
import { buildHeaders, buildPayload } from '../../lib/request.js';

// Metrics
const stepLatency = new Trend('step_latency', true);
const stepSuccess = new Rate('step_success');
const droppedIterations = new Counter('dropped_iterations');

// Config from environment
const MAX_RPS = parseInt(__ENV.MAX_RPS || '12000');   // Default max for throughput tests
const STEP_DURATION = parseInt(__ENV.STEP_DURATION || '15');  // Shorter steps
const PREFLIGHT = __ENV.PREFLIGHT === '1';  // Preflight mode: 1 request, log response
const target = getTarget();

// RPS steps - covers typical operating range up to 12K RPS
const RPS_STEPS = [200, 500, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 8000, 10000, 12000]
  .filter(rps => rps <= MAX_RPS);

/**
 * Calculate VU count for a given RPS
 *
 * Single-machine considerations:
 * - Each VU needs CPU for request/response processing
 * - Too many VUs = k6 starves the proxies
 * - Fast endpoints (0ms latency) need fewer VUs
 *
 * Observed: With 1.3ms p95 latency, each VU achieves ~30 RPS.
 * To hit 12K RPS, we need 12000/30 = 400 VUs minimum.
 *
 * Heuristic for instant-response backends:
 * - 1 VU can sustain ~25-35 RPS with connection reuse
 * - preAllocated = rps / 25 (more aggressive)
 * - maxVUs = rps / 20 (allow headroom for burst)
 * - Hard cap at 600/800 VUs for 12K+ RPS
 *
 * At 12K RPS: preAlloc=480, max=600 → each VU targets 20-25 RPS
 */
function calculateVUs(rps) {
  const preAlloc = Math.min(Math.max(Math.ceil(rps / 25), 10), 600);
  const max = Math.min(Math.max(Math.ceil(rps / 20), 20), 800);
  return { preAlloc, max };
}

// Build k6 scenarios dynamically
function buildScenarios() {
  // In preflight mode, we only need a minimal scenario - the real work is in setup()
  if (PREFLIGHT) {
    return {
      preflight: {
        executor: 'shared-iterations',
        iterations: 1,
        vus: 1,
        maxDuration: '10s',
      },
    };
  }

  const scenarios = {};
  let startTime = 0;

  // Warmup - very light load to establish connections
  scenarios['warmup'] = {
    executor: 'constant-arrival-rate',
    rate: 100,
    timeUnit: '1s',
    duration: '5s',
    preAllocatedVUs: 10,
    maxVUs: 15,
    startTime: `${startTime}s`,
    tags: { step: 'warmup', target_rps: '100' },
  };
  startTime += 5;

  // Each RPS step
  RPS_STEPS.forEach((rps) => {
    const { preAlloc, max } = calculateVUs(rps);
    scenarios[`step_${rps}`] = {
      executor: 'constant-arrival-rate',
      rate: rps,
      timeUnit: '1s',
      duration: `${STEP_DURATION}s`,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
      startTime: `${startTime}s`,
      tags: { step: `step_${rps}`, target_rps: String(rps) },
      gracefulStop: '3s',  // Allow graceful completion
    };
    startTime += STEP_DURATION + 2;  // 2s gap between steps for recovery
  });

  return scenarios;
}

// Build thresholds dynamically to force k6 to track per-scenario metrics
function buildThresholds() {
  const thresholds = {
    // Global thresholds (won't abort, just for tracking)
    'http_req_duration': ['p(95)<5000'],  // 5s max (never fails)
    'http_req_failed': ['rate<0.99'],     // 99% error tolerance (never fails)
  };

  // Add per-scenario thresholds - this forces k6 to track metrics per scenario
  RPS_STEPS.forEach(rps => {
    const scenarioName = `step_${rps}`;
    thresholds[`http_req_duration{scenario:${scenarioName}}`] = ['p(95)<5000'];
    thresholds[`http_reqs{scenario:${scenarioName}}`] = ['count>0'];
  });

  // Also track warmup
  thresholds['http_req_duration{scenario:warmup}'] = ['p(95)<5000'];
  thresholds['http_reqs{scenario:warmup}'] = ['count>0'];

  return thresholds;
}

export const options = {
  scenarios: buildScenarios(),
  thresholds: buildThresholds(),

  // Single-machine optimized HTTP settings
  batch: 15,                     // Lower batch size to reduce CPU spikes
  batchPerHost: 15,              // Lower per-host batch
  noConnectionReuse: false,      // MUST reuse connections
  noVUConnectionReuse: false,    // MUST reuse across iterations
  insecureSkipTLSVerify: true,
  userAgent: 'k6-benchmark/2.0',

  // DNS caching to reduce overhead
  dns: {
    ttl: '5m',
    select: 'first',
  },

  // Include per-scenario summary stats
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(50)', 'p(90)', 'p(95)', 'p(99)', 'count'],
};

export function setup() {
  // ============================================
  // PREFLIGHT MODE: Make 1 request, log response, verify VidaiMock
  // ============================================
  if (PREFLIGHT) {
    console.log(`\n${'='.repeat(70)}`);
    console.log(`  PREFLIGHT CHECK - ${target.name}`);
    console.log(`${'='.repeat(70)}`);
    console.log(`  Target:  ${target.name}`);
    console.log(`  URL:     ${target.url}${target.path}`);
    console.log(`  Key:     ${target.key}`);
    if (target.model) {
      console.log(`  Model:   ${target.model}`);
    }
    console.log(`${'='.repeat(70)}\n`);

    // Make request using EXACT same code path as benchmark
    const headers = buildHeaders(target, { responseSize: 'small' });
    const payload = buildPayload('Hi', { target });

    console.log(`  Request Headers: ${JSON.stringify(headers, null, 2)}`);
    console.log(`  Request Payload: ${payload}`);
    console.log('');

    const start = Date.now();
    const res = http.post(`${target.url}${target.path}`, payload, {
      headers: headers,
      timeout: '30s',
    });
    const duration = Date.now() - start;

    console.log(`  Response Status: ${res.status}`);
    console.log(`  Response Time:   ${duration}ms`);
    console.log(`  Response Size:   ${res.body ? res.body.length : 0} bytes`);
    console.log('');

    // Log full response body for inspection
    console.log(`  Response Body:`);
    console.log(`  ${'-'.repeat(60)}`);
    if (res.body) {
      // Pretty print if JSON
      try {
        const parsed = JSON.parse(res.body);
        console.log(`  ${JSON.stringify(parsed, null, 2).split('\n').join('\n  ')}`);
      } catch (e) {
        // Not JSON, print raw (first 2000 chars)
        console.log(`  ${res.body.substring(0, 2000)}`);
      }
    } else {
      console.log('  (empty body)');
    }
    console.log(`  ${'-'.repeat(60)}`);
    console.log('');

    // Check for VidaiMock signature
    const body = res.body || '';
    const hasQuickBrownFox = body.includes('quick brown fox');
    const hasChatCmpl = body.includes('chatcmpl-');
    const hasVidaiMockSignature = hasQuickBrownFox || hasChatCmpl;

    if (hasVidaiMockSignature) {
      const signature = hasQuickBrownFox ? 'quick brown fox' : 'chatcmpl-';
      console.log(`  ✓ PREFLIGHT PASSED: VidaiMock signature found ("${signature}")`);
    } else {
      console.log(`  ✗ PREFLIGHT FAILED: VidaiMock signature NOT found`);
      console.log(`    Expected: "quick brown fox" or "chatcmpl-" in response body`);
      console.log(`    This proxy may not be routing to VidaiMock correctly.`);
    }
    console.log(`\n${'='.repeat(70)}\n`);

    return {
      preflight: true,
      target: target.id,
      target_name: target.name,
      status: res.status,
      duration_ms: duration,
      response_size: res.body ? res.body.length : 0,
      response_body: res.body ? res.body.substring(0, 5000) : '',
      has_vidaimock_signature: hasVidaiMockSignature,
      signature_found: hasQuickBrownFox ? 'quick brown fox' : (hasChatCmpl ? 'chatcmpl-' : null),
      passed: res.status === 200 && hasVidaiMockSignature,
    };
  }

  // ============================================
  // NORMAL MODE: Print test config
  // ============================================
  const scenarios = buildScenarios();
  const totalDuration = Object.values(scenarios).reduce((sum, s) => {
    return sum + parseInt(s.duration) + 2;
  }, 0);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  THROUGHPUT STEPWISE - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  URL:            ${target.url}${target.path}`);
  console.log(`  RPS Steps:      ${RPS_STEPS.join(', ')}`);
  console.log(`  Step Duration:  ${STEP_DURATION}s each`);
  console.log(`  Total Duration: ~${Math.round(totalDuration)}s`);
  console.log(`\n  VU Allocation per step:`);
  RPS_STEPS.forEach(rps => {
    const { preAlloc, max } = calculateVUs(rps);
    console.log(`    ${rps} RPS: ${preAlloc}-${max} VUs`);
  });
  console.log(`${'='.repeat(70)}\n`);

  // Verify target is reachable
  try {
    const testRes = http.get(`${target.url.replace('/v1/chat/completions', '')}/health`, { timeout: '5s' });
    if (testRes.status !== 200) {
      console.log(`  NOTE: Health check returned status ${testRes.status}`);
    }
  } catch (e) {
    console.log(`  NOTE: Health check not available`);
  }

  return { startTime: Date.now() };
}

export default function() {
  const scenario = exec.scenario.name || 'unknown';

  // Small response, no latency - pure throughput test
  const headers = buildHeaders(target, { responseSize: 'small' });
  const payload = buildPayload('Hi', { target });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id, scenario: scenario },
    timeout: '10s',  // Shorter timeout for throughput tests
  });
  const duration = Date.now() - start;

  stepLatency.add(duration, { scenario: scenario });

  const success = check(res, {
    'status 200': (r) => r.status === 200,
  });

  stepSuccess.add(success, { scenario: scenario });
}

export function handleSummary(data) {
  // ============================================
  // PREFLIGHT MODE: Output preflight results
  // ============================================
  if (PREFLIGHT) {
    // The setup() data is passed via the state object
    // We need to extract preflight results and output them
    const preflightResult = {
      test_name: 'preflight',
      target: target.id,
      target_name: target.name,
      timestamp: new Date().toISOString(),
      // Note: actual response data is logged to console in setup()
      // This JSON just confirms the test ran
    };

    return {
      [`results/preflight_${target.id}.json`]: JSON.stringify(preflightResult, null, 2),
    };
  }

  // ============================================
  // NORMAL MODE: Process throughput results
  // ============================================
  const steps = [];
  const httpReqDuration = data.metrics.http_req_duration;
  const httpReqs = data.metrics.http_reqs;
  const httpReqFailed = data.metrics.http_req_failed;

  // Debug: Log available metric keys to understand k6's format
  const metricKeys = Object.keys(data.metrics).filter(k =>
    k.includes('step_') || k.includes('scenario')
  );
  if (metricKeys.length > 0) {
    console.log(`\n  Found ${metricKeys.length} scenario-tagged metrics`);
  }

  // Try to extract per-scenario metrics using our custom step_latency Trend
  // k6 groups custom metrics by tags when using thresholds or summaryTrendStats
  const stepLatencyMetric = data.metrics.step_latency;

  // Method 1: Check if k6 exposed per-scenario sub-metrics
  for (const targetRPS of RPS_STEPS) {
    const scenarioName = `step_${targetRPS}`;

    // Try multiple key formats that k6 might use
    const keyFormats = [
      `http_req_duration{scenario:${scenarioName}}`,
      `http_reqs{scenario:${scenarioName}}`,
      `step_latency{scenario:${scenarioName}}`,
    ];

    // Check for tagged metrics using k6's format
    const durationKey = `http_req_duration{scenario:${scenarioName}}`;
    const reqsKey = `http_reqs{scenario:${scenarioName}}`;
    const failedKey = `http_req_failed{scenario:${scenarioName}}`;

    const durationMetric = data.metrics[durationKey];
    const reqsMetric = data.metrics[reqsKey];
    const failedMetric = data.metrics[failedKey];

    if (reqsMetric?.values?.count > 0) {
      const stepReqCount = reqsMetric.values.count;
      const achievedRPS = stepReqCount / STEP_DURATION;
      const errorRate = failedMetric?.values?.rate || 0;

      steps.push({
        target_rps: targetRPS,
        achieved_rps: Math.round(achievedRPS),
        successful_rps: Math.round(achievedRPS * (1 - errorRate)),
        error_rate: errorRate,
        total_requests: stepReqCount,
        p50_ms: durationMetric?.values?.['p(50)'] || 0,
        p95_ms: durationMetric?.values?.['p(95)'] || 0,
        p99_ms: durationMetric?.values?.['p(99)'] || 0,
        avg_ms: durationMetric?.values?.avg || 0,
        max_ms: durationMetric?.values?.max || 0,
        stable: errorRate < 0.05 && achievedRPS >= targetRPS * 0.95,
        saturated: achievedRPS < targetRPS * 0.90,
        estimated: false,
      });
    }
  }

  // Method 2: Use group data if available (k6 groups by scenario automatically)
  if (steps.length === 0 && data.root_group?.groups) {
    console.log('\n  Trying group-based metrics...');
    for (const [groupName, groupData] of Object.entries(data.root_group.groups)) {
      const match = groupName.match(/step_(\d+)/);
      if (match) {
        const targetRPS = parseInt(match[1]);
        const checks = groupData.checks || {};
        const totalChecks = Object.values(checks).reduce((sum, c) => sum + (c.passes || 0) + (c.fails || 0), 0);
        const failedChecks = Object.values(checks).reduce((sum, c) => sum + (c.fails || 0), 0);

        if (totalChecks > 0) {
          const achievedRPS = totalChecks / STEP_DURATION;
          const errorRate = failedChecks / totalChecks;

          steps.push({
            target_rps: targetRPS,
            achieved_rps: Math.round(achievedRPS),
            successful_rps: Math.round(achievedRPS * (1 - errorRate)),
            error_rate: errorRate,
            total_requests: totalChecks,
            p50_ms: httpReqDuration?.values?.['p(50)'] || 0,  // Aggregate fallback
            p95_ms: httpReqDuration?.values?.['p(95)'] || 0,
            p99_ms: httpReqDuration?.values?.['p(99)'] || 0,
            avg_ms: httpReqDuration?.values?.avg || 0,
            max_ms: httpReqDuration?.values?.max || 0,
            stable: errorRate < 0.05 && achievedRPS >= targetRPS * 0.95,
            saturated: achievedRPS < targetRPS * 0.90,
            estimated: false,
          });
        }
      }
    }
  }

  // Fallback to aggregate if no per-scenario metrics
  if (steps.length === 0 && httpReqs?.values?.count > 0) {
    console.log('\n  NOTE: Using aggregate metrics (per-scenario not available)\n');

    const totalReqs = httpReqs.values.count;
    const errorRate = httpReqFailed?.values?.rate || 0;
    const p50 = httpReqDuration?.values?.['p(50)'] || 0;
    const p95 = httpReqDuration?.values?.['p(95)'] || 0;
    const p99 = httpReqDuration?.values?.['p(99)'] || 0;

    // Calculate average RPS across test
    const totalTestTime = RPS_STEPS.length * (STEP_DURATION + 2) + 5;
    const avgRPS = totalReqs / totalTestTime;

    RPS_STEPS.forEach(targetRPS => {
      const estimated = targetRPS <= avgRPS * 1.2 ? targetRPS : Math.round(avgRPS);
      steps.push({
        target_rps: targetRPS,
        achieved_rps: estimated,
        successful_rps: Math.round(estimated * (1 - errorRate)),
        error_rate: errorRate,
        total_requests: estimated * STEP_DURATION,
        p50_ms: p50,
        p95_ms: p95,
        p99_ms: p99,
        avg_ms: httpReqDuration?.values?.avg || 0,
        max_ms: httpReqDuration?.values?.max || 0,
        stable: errorRate < 0.05 && estimated >= targetRPS * 0.95,
        saturated: estimated < targetRPS * 0.90,
        estimated: true,
      });
    });
  }

  steps.sort((a, b) => a.target_rps - b.target_rps);

  // Find max stable (achieved >= 95% target AND < 5% errors)
  const stableSteps = steps.filter(s => s.stable);
  const maxStable = stableSteps.length > 0 ? stableSteps[stableSteps.length - 1] : null;

  // Find saturation point (first step where achieved < 90% target)
  const saturationStep = steps.find(s => s.saturated);

  const peakAchieved = Math.max(...steps.map(s => s.achieved_rps));
  const peakSuccessful = Math.max(...steps.map(s => s.successful_rps));

  // Build summary table
  let table = `
${'='.repeat(105)}
  THROUGHPUT STEPWISE RESULTS - ${target.name}
${'='.repeat(105)}

  Step | Target | Achieved | Success | Errors  |   p50   |   p95   |   p99   | Status
  -----|--------|----------|---------|---------|---------|---------|---------|--------
`;

  steps.forEach((step, i) => {
    let status;
    if (step.stable) status = 'STABLE';
    else if (step.saturated) status = 'SATURATED';
    else if (step.error_rate < 0.20) status = 'DEGRADED';
    else status = 'FAILING';

    const p50 = `${step.p50_ms.toFixed(1)}ms`;
    const p95 = `${step.p95_ms.toFixed(1)}ms`;
    const p99 = `${step.p99_ms.toFixed(1)}ms`;
    const errorPct = (step.error_rate * 100).toFixed(1);

    table += `  ${String(i + 1).padStart(4)} | ${String(step.target_rps).padStart(6)} | ${String(step.achieved_rps).padStart(8)} | ${String(step.successful_rps).padStart(7)} | ${errorPct.padStart(6)}% | ${p50.padStart(7)} | ${p95.padStart(7)} | ${p99.padStart(7)} | ${status}\n`;
  });

  table += `
${'='.repeat(105)}
  SUMMARY
${'='.repeat(105)}
`;

  if (maxStable) {
    table += `
  Max Stable RPS:      ${maxStable.achieved_rps} (target: ${maxStable.target_rps})
  p95 @ Max Stable:    ${maxStable.p95_ms.toFixed(2)}ms
  p99 @ Max Stable:    ${maxStable.p99_ms.toFixed(2)}ms
`;
  } else {
    table += `
  Max Stable RPS:      NONE (no step achieved stable throughput)
`;
  }

  if (saturationStep) {
    table += `  Saturation Point:   ${saturationStep.target_rps} RPS (achieved only ${saturationStep.achieved_rps})
  NOTE: Saturation means k6 couldn't generate enough load - increase VUs or run on separate machine.
`;
  }

  table += `
  Peak Achieved:       ${peakAchieved} RPS
  Peak Successful:     ${peakSuccessful} RPS

${'='.repeat(105)}`;

  // Build headline - note if we hit k6 saturation before finding system limit
  let headline;
  if (!maxStable) {
    headline = `${target.name}: NO STABLE THROUGHPUT`;
  } else if (saturationStep && maxStable.target_rps === saturationStep.target_rps - RPS_STEPS[RPS_STEPS.indexOf(saturationStep.target_rps) - 1] ||
             (saturationStep && RPS_STEPS.indexOf(maxStable.target_rps) === RPS_STEPS.indexOf(saturationStep.target_rps) - 1)) {
    // Saturation occurred right after max stable - we hit k6 limit, not system limit
    headline = `${target.name}: ${maxStable.achieved_rps}+ RPS stable @ ${maxStable.p95_ms.toFixed(1)}ms p95 (k6 saturated)`;
  } else {
    headline = `${target.name}: ${maxStable.achieved_rps} RPS stable @ ${maxStable.p95_ms.toFixed(1)}ms p95`;
  }

  table += `
  HEADLINE: ${headline}
${'='.repeat(105)}
`;

  console.log(table);

  const jsonResults = {
    test_name: 'throughput_stepwise',
    target: target.id,
    target_name: target.name,
    dimension: 'throughput',
    timestamp: new Date().toISOString(),
    config: {
      rps_steps: RPS_STEPS,
      step_duration_seconds: STEP_DURATION,
      max_rps_configured: MAX_RPS,
    },
    steps: steps,
    summary: {
      max_stable_rps: maxStable?.achieved_rps || null,
      max_stable_target: maxStable?.target_rps || null,
      p95_at_max_stable_ms: maxStable?.p95_ms || null,
      p99_at_max_stable_ms: maxStable?.p99_ms || null,
      saturation_point_rps: saturationStep?.target_rps || null,
      peak_achieved_rps: peakAchieved,
      peak_successful_rps: peakSuccessful,
      headline: headline,
    },
  };

  return {
    stdout: table,
    [`results/throughput_stepwise_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
