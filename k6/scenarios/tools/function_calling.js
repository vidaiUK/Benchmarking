/**
 * Tool/Function Calling Test
 *
 * Tests how gateways handle function/tool calling requests and responses.
 * Measures overhead of proxies that parse and transform tool_calls.
 *
 * Tool calling is increasingly important for AI agents.
 * Proxies that inspect tool calls may have higher overhead.
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/tools/function_calling.js
 *   k6 run -e TARGET=vidai -e RPS=3000 k6/scenarios/tools/function_calling.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   RPS         - Requests per second (default: 5000)
 *   DURATION    - Test duration (default: 60s)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders, buildToolPayload } from '../../lib/request.js';

// Metrics
const toolLatency = new Trend('tool_latency', true);
const toolSuccess = new Rate('tool_success');
const totalRequests = new Counter('tool_total_requests');
const hasToolCalls = new Counter('tool_has_calls');
const noToolCalls = new Counter('tool_no_calls');

// Config
const RPS = parseInt(__ENV.RPS || '5000');
const DURATION = __ENV.DURATION || '60s';
const target = getTarget();

// Calculate VUs
function calculateVUs(rps) {
  const preAlloc = Math.min(Math.max(Math.ceil(rps / 20), 10), 400);
  const max = Math.min(Math.max(Math.ceil(rps / 15), 20), 500);
  return { preAlloc, max };
}

const { preAlloc, max } = calculateVUs(RPS);

export const options = {
  scenarios: {
    tool_calling_test: {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
    },
  },
  ...HTTP_SETTINGS,
};

export function setup() {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  TOOL CALLING TEST - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  RPS:            ${RPS}`);
  console.log(`  Duration:       ${DURATION}`);
  console.log(`  VUs:            ${preAlloc}-${max}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  This test measures function/tool calling overhead.`);
  console.log(`  Request includes "tools" parameter.`);
  console.log(`  Response should include "tool_calls" in the message.`);
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now() };
}

export default function() {
  const headers = buildHeaders(target, { responseSize: 'small' });
  const payload = buildToolPayload('get_weather', target);

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  toolLatency.add(duration);
  totalRequests.add(1);

  // Check for tool_calls in response
  let hasTools = false;
  try {
    const body = JSON.parse(res.body || '{}');
    hasTools = body.choices?.[0]?.message?.tool_calls?.length > 0;
  } catch {
    // Invalid JSON
  }

  if (hasTools) {
    hasToolCalls.add(1);
  } else {
    noToolCalls.add(1);
  }

  const success = check(res, {
    'status 200': (r) => r.status === 200,
    'has tool_calls': () => hasTools,
    'valid JSON': (r) => {
      try {
        JSON.parse(r.body);
        return true;
      } catch {
        return false;
      }
    },
  });

  toolSuccess.add(success);
}

export function handleSummary(data) {
  const latency = data.metrics.tool_latency?.values || {};
  const total = data.metrics.tool_total_requests?.values?.count || 0;
  const withTools = data.metrics.tool_has_calls?.values?.count || 0;
  const withoutTools = data.metrics.tool_no_calls?.values?.count || 0;
  const successRate = data.metrics.tool_success?.values?.rate || 0;
  const durationSec = parseInt(DURATION);

  const toolRate = total > 0 ? (withTools / total * 100).toFixed(1) : 0;

  let summary = `
${'='.repeat(80)}
  TOOL CALLING RESULTS - ${target.name}
${'='.repeat(80)}

  Configuration:
    Target RPS:       ${RPS}
    Duration:         ${DURATION}

  Latency:
    p50:              ${latency['p(50)']?.toFixed(1) || 0}ms
    p95:              ${latency['p(95)']?.toFixed(1) || 0}ms
    p99:              ${latency['p(99)']?.toFixed(1) || 0}ms
    avg:              ${latency.avg?.toFixed(1) || 0}ms

  Performance:
    Total Requests:   ${total}
    Achieved RPS:     ${Math.round(total / durationSec)}
    With tool_calls:  ${withTools} (${toolRate}%)
    Without:          ${withoutTools}
    Check Pass Rate:  ${(successRate * 100).toFixed(1)}%

${'='.repeat(80)}
  ANALYSIS
${'='.repeat(80)}

`;

  let grade, gradeReason;
  const toolRateNum = total > 0 ? withTools / total : 0;

  if (toolRateNum >= 0.99) {
    grade = 'A';
    gradeReason = 'Excellent - tool calling works correctly';
  } else if (toolRateNum >= 0.95) {
    grade = 'B';
    gradeReason = 'Good - most responses have tool_calls';
  } else if (toolRateNum >= 0.80) {
    grade = 'C';
    gradeReason = 'Fair - some tool call issues';
  } else if (toolRateNum >= 0.50) {
    grade = 'D';
    gradeReason = 'Poor - many tool call failures';
  } else {
    grade = 'F';
    gradeReason = 'Failing - tool calling broken';
  }

  summary += `  Tool Calling Grade: ${grade}
  Reason:             ${gradeReason}

`;

  const headline = `${target.name}: ${toolRate}% tool calls, ${latency['p(95)']?.toFixed(1) || 0}ms p95`;
  summary += `${'='.repeat(80)}
  HEADLINE: ${headline}
${'='.repeat(80)}
`;

  console.log(summary);

  const jsonResults = {
    test_name: 'tool_calling',
    target: target.id,
    target_name: target.name,
    dimension: 'tools',
    timestamp: new Date().toISOString(),
    config: {
      target_rps: RPS,
      duration: DURATION,
    },
    results: {
      latency: {
        p50_ms: latency['p(50)'] || 0,
        p95_ms: latency['p(95)'] || 0,
        p99_ms: latency['p(99)'] || 0,
        avg_ms: latency.avg || 0,
      },
      total_requests: total,
      achieved_rps: Math.round(total / durationSec),
      with_tool_calls: withTools,
      without_tool_calls: withoutTools,
      tool_call_rate: toolRateNum,
      check_pass_rate: successRate,
    },
    analysis: {
      grade: grade,
      grade_reason: gradeReason,
    },
    summary: {
      headline: headline,
    },
  };

  return {
    stdout: summary,
    [`results/tools_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
