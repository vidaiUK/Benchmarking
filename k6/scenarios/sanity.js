/**
 * Sanity Test - Quick Validation of All Dimensions
 *
 * This test quickly validates that VidaiMock and all gateways are working
 * before running the full benchmark suite. Touches all dimensions:
 * - Response sizes (small, medium, large)
 * - Latency injection
 * - Chaos/error injection
 * - Streaming
 * - Tool calling
 *
 * Total duration: ~2-3 minutes per gateway
 *
 * Usage:
 *   k6 run -e TARGET=baseline k6/scenarios/sanity.js
 *   k6 run -e TARGET=vidai k6/scenarios/sanity.js
 *
 * Environment:
 *   TARGET - Gateway to test
 */

import http from 'k6/http';
import { check, group } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget } from '../lib/config.js';
import { buildHeaders, buildPayload, buildToolPayload } from '../lib/request.js';

// Metrics
const sanityPass = new Counter('sanity_checks_passed');
const sanityFail = new Counter('sanity_checks_failed');

const target = getTarget();

export const options = {
  scenarios: {
    sanity: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '5m',
    },
  },
  thresholds: {
    'sanity_checks_failed': ['count==0'],
  },
};

export function setup() {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  SANITY TEST - ${target.name}`);
  console.log(`${'='.repeat(60)}`);
  console.log(`  URL: ${target.url}${target.path}`);
  console.log(`${'='.repeat(60)}\n`);
  return {};
}

function runCheck(name, checkFn, successMsg, failMsg) {
  const passed = checkFn();
  if (passed) {
    console.log(`  [PASS] ${name}: ${successMsg}`);
    sanityPass.add(1);
  } else {
    console.log(`  [FAIL] ${name}: ${failMsg}`);
    sanityFail.add(1);
  }
  return passed;
}

export default function() {
  let allPassed = true;

  // ============================================
  // 1. Basic Request
  // ============================================
  console.log('\n--- Basic Request ---');

  const basicRes = http.post(
    `${target.url}${target.path}`,
    buildPayload('Hello', { target }),
    { headers: buildHeaders(target), timeout: '30s' }
  );

  allPassed &= runCheck(
    'Basic request',
    () => basicRes.status === 200,
    `Status ${basicRes.status}`,
    `Status ${basicRes.status} (expected 200)`
  );

  allPassed &= runCheck(
    'Valid JSON response',
    () => {
      try {
        const body = JSON.parse(basicRes.body);
        return body.choices && body.choices.length > 0;
      } catch {
        return false;
      }
    },
    'Response has choices array',
    'Invalid response structure'
  );

  // ============================================
  // 2. Response Sizes
  // ============================================
  console.log('\n--- Response Sizes ---');

  for (const size of ['small', 'medium', 'large']) {
    const res = http.post(
      `${target.url}${target.path}`,
      buildPayload('Test', { target }),
      { headers: buildHeaders(target, { responseSize: size }), timeout: '30s' }
    );

    const expectedMin = size === 'small' ? 500 : size === 'medium' ? 5000 : 20000;
    const expectedMax = size === 'small' ? 3000 : size === 'medium' ? 20000 : 100000;
    const actualSize = res.body.length;

    allPassed &= runCheck(
      `${size} response`,
      () => res.status === 200 && actualSize >= expectedMin && actualSize <= expectedMax,
      `${actualSize} bytes (expected ${expectedMin}-${expectedMax})`,
      `${actualSize} bytes, status ${res.status}`
    );
  }

  // ============================================
  // 3. Latency Injection
  // ============================================
  console.log('\n--- Latency Injection ---');

  const latencyStart = Date.now();
  const latencyRes = http.post(
    `${target.url}${target.path}`,
    buildPayload('Test', { target }),
    { headers: buildHeaders(target, { latencyMs: 200, responseSize: 'small' }), timeout: '30s' }
  );
  const latencyDuration = Date.now() - latencyStart;

  allPassed &= runCheck(
    '200ms latency injection',
    () => latencyRes.status === 200 && latencyDuration >= 180 && latencyDuration <= 400,
    `${latencyDuration}ms`,
    `${latencyDuration}ms (expected 180-400ms)`
  );

  // ============================================
  // 4. Chaos Injection
  // ============================================
  console.log('\n--- Chaos Injection ---');

  // 100% chaos should always fail
  const chaosRes = http.post(
    `${target.url}${target.path}`,
    buildPayload('Test', { target }),
    { headers: buildHeaders(target, { chaosDropPct: 100 }), timeout: '30s' }
  );

  allPassed &= runCheck(
    '100% chaos drop',
    () => chaosRes.status === 500 && chaosRes.body.includes('Simulated'),
    `Status 500 with "Simulated" body`,
    `Status ${chaosRes.status}, body: ${chaosRes.body?.substring(0, 50)}`
  );

  // 50% chaos - run 20 requests, expect mix
  let chaosSuccess = 0, chaosFail = 0;
  for (let i = 0; i < 20; i++) {
    const res = http.post(
      `${target.url}${target.path}`,
      buildPayload('Test', { target }),
      { headers: buildHeaders(target, { chaosDropPct: 50 }), timeout: '10s' }
    );
    if (res.status === 200) chaosSuccess++;
    else chaosFail++;
  }

  allPassed &= runCheck(
    '50% chaos rate',
    () => chaosSuccess >= 5 && chaosFail >= 5,  // Expect at least 5 of each
    `${chaosSuccess} success, ${chaosFail} fail`,
    `${chaosSuccess} success, ${chaosFail} fail (expected mix)`
  );

  // ============================================
  // 5. Streaming
  // ============================================
  console.log('\n--- Streaming ---');

  const streamRes = http.post(
    `${target.url}${target.path}`,
    buildPayload('Hi', { target, stream: true }),
    { headers: buildHeaders(target), timeout: '30s' }
  );

  allPassed &= runCheck(
    'Streaming response',
    () => streamRes.status === 200 && streamRes.body.startsWith('data:'),
    'SSE format (data: prefix)',
    `Status ${streamRes.status}, body: ${streamRes.body?.substring(0, 50)}`
  );

  // ============================================
  // 6. Tool Calling
  // ============================================
  console.log('\n--- Tool Calling ---');

  const toolRes = http.post(
    `${target.url}${target.path}`,
    buildToolPayload('get_weather', target),
    { headers: buildHeaders(target), timeout: '30s' }
  );

  allPassed &= runCheck(
    'Tool calling response',
    () => {
      if (toolRes.status !== 200) return false;
      try {
        const body = JSON.parse(toolRes.body);
        return body.choices?.[0]?.message?.tool_calls?.length > 0;
      } catch {
        return false;
      }
    },
    'Has tool_calls in response',
    `Status ${toolRes.status}, body: ${toolRes.body?.substring(0, 100)}`
  );

  // ============================================
  // Summary
  // ============================================
  console.log(`\n${'='.repeat(60)}`);
  if (allPassed) {
    console.log(`  SANITY TEST PASSED - ${target.name}`);
    console.log(`  All dimensions validated successfully`);
  } else {
    console.log(`  SANITY TEST FAILED - ${target.name}`);
    console.log(`  Some checks did not pass`);
  }
  console.log(`${'='.repeat(60)}\n`);
}

export function handleSummary(data) {
  const passed = data.metrics.sanity_checks_passed?.values?.count || 0;
  const failed = data.metrics.sanity_checks_failed?.values?.count || 0;

  const status = failed === 0 ? 'PASSED' : 'FAILED';

  const summary = `
${'='.repeat(60)}
  SANITY TEST SUMMARY - ${target.name}
${'='.repeat(60)}
  Status:  ${status}
  Passed:  ${passed}
  Failed:  ${failed}
${'='.repeat(60)}
`;

  console.log(summary);

  return {
    stdout: summary,
    [`results/sanity_${target.id}.json`]: JSON.stringify({
      test_name: 'sanity',
      target: target.id,
      target_name: target.name,
      timestamp: new Date().toISOString(),
      passed: passed,
      failed: failed,
      status: status,
    }, null, 2),
  };
}
