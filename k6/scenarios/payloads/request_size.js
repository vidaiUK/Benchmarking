/**
 * Request Size Test (Large Prompts)
 *
 * Tests how gateways handle large request payloads (prompts).
 * This is different from response payload size - this tests INPUT size.
 *
 * Request sizes:
 *   - minimal:  ~100 bytes (simple question)
 *   - chat:     ~4KB (10-turn conversation history)
 *   - document: ~16KB (RAG with context)
 *   - long:     ~64KB (full document analysis)
 *
 * Usage:
 *   k6 run -e TARGET=vidai k6/scenarios/payloads/request_size.js
 *   k6 run -e TARGET=vidai -e SIZE=document k6/scenarios/payloads/request_size.js
 *   k6 run -e TARGET=vidai -e RPS=3000 k6/scenarios/payloads/request_size.js
 *
 * Environment:
 *   TARGET      - Gateway to test
 *   SIZE        - Request size: minimal, chat, document, long (default: all)
 *   RPS         - Requests per second (default: 5000)
 *   DURATION    - Test duration per size (default: 30s)
 */

import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { getTarget, HTTP_SETTINGS } from '../../lib/config.js';
import { buildHeaders } from '../../lib/request.js';

// Request size definitions
const REQUEST_SIZES = {
  minimal: { bytes: 100, description: 'Simple question' },
  chat: { bytes: 4000, description: '10-turn conversation' },
  document: { bytes: 16000, description: 'RAG with context' },
  long: { bytes: 64000, description: 'Full document' },
};

// Metrics per size
const sizeLatency = {
  minimal: new Trend('request_size_latency_minimal', true),
  chat: new Trend('request_size_latency_chat', true),
  document: new Trend('request_size_latency_document', true),
  long: new Trend('request_size_latency_long', true),
};
const sizeSuccess = {
  minimal: new Rate('request_size_success_minimal'),
  chat: new Rate('request_size_success_chat'),
  document: new Rate('request_size_success_document'),
  long: new Rate('request_size_success_long'),
};
const sizeRequests = {
  minimal: new Counter('request_size_requests_minimal'),
  chat: new Counter('request_size_requests_chat'),
  document: new Counter('request_size_requests_document'),
  long: new Counter('request_size_requests_long'),
};
const totalRequests = new Counter('request_size_total_requests');

// Config
const SIZE = __ENV.SIZE || 'all';
const RPS = parseInt(__ENV.RPS || '5000');
const DURATION = __ENV.DURATION || '30s';
const target = getTarget();

// Pre-generate prompts of each size (done once at init)
const FILLER = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';

function generatePrompt(sizeBytes) {
  const repeats = Math.ceil(sizeBytes / FILLER.length);
  return FILLER.repeat(repeats).substring(0, sizeBytes);
}

// Pre-generated payloads
const PAYLOADS = {};
for (const [sizeName, config] of Object.entries(REQUEST_SIZES)) {
  const content = generatePrompt(config.bytes);
  const model = 'gpt-4';  // Will be overridden per-target
  PAYLOADS[sizeName] = {
    content: content,
    actualBytes: content.length,
  };
}

// Calculate VUs - more conservative for large payloads
function calculateVUs(rps, sizeName) {
  // Large payloads need fewer VUs (more CPU per request)
  const sizeMultiplier = sizeName === 'long' ? 0.5 : (sizeName === 'document' ? 0.7 : 1);
  const preAlloc = Math.min(Math.max(Math.ceil(rps / 20 * sizeMultiplier), 10), 400);
  const max = Math.min(Math.max(Math.ceil(rps / 15 * sizeMultiplier), 20), 500);
  return { preAlloc, max };
}

// Build scenarios
function buildScenarios() {
  const scenarios = {};
  const sizes = SIZE === 'all' ? Object.keys(REQUEST_SIZES) : [SIZE];
  let startTime = 0;

  sizes.forEach(sizeName => {
    const { preAlloc, max } = calculateVUs(RPS, sizeName);
    scenarios[`size_${sizeName}`] = {
      executor: 'constant-arrival-rate',
      rate: RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: preAlloc,
      maxVUs: max,
      startTime: `${startTime}s`,
      tags: { size: sizeName },
      env: { CURRENT_SIZE: sizeName },
    };
    startTime += parseInt(DURATION) + 5;
  });

  return scenarios;
}

export const options = {
  scenarios: buildScenarios(),
  ...HTTP_SETTINGS,
};

export function setup() {
  const scenarios = buildScenarios();
  const totalDuration = Object.values(scenarios).reduce((sum, s) => {
    return sum + parseInt(s.duration) + 5;
  }, 0);

  console.log(`\n${'='.repeat(70)}`);
  console.log(`  REQUEST SIZE TEST (Large Prompts) - ${target.name}`);
  console.log(`${'='.repeat(70)}`);
  console.log(`  Target:         ${target.name}`);
  console.log(`  Sizes:          ${SIZE === 'all' ? Object.keys(REQUEST_SIZES).join(', ') : SIZE}`);
  console.log(`  RPS:            ${RPS}`);
  console.log(`  Duration:       ${DURATION} per size`);
  console.log(`  Total Duration: ~${totalDuration}s`);
  console.log(`${'='.repeat(70)}`);
  console.log(`\n  Request Sizes:`);
  for (const [name, config] of Object.entries(REQUEST_SIZES)) {
    const actual = PAYLOADS[name].actualBytes;
    console.log(`    ${name.padEnd(10)}: ~${config.bytes} bytes (${config.description})`);
  }
  console.log(`${'='.repeat(70)}\n`);

  return { startTime: Date.now() };
}

export default function() {
  const sizeName = __ENV.CURRENT_SIZE || 'minimal';
  const payloadData = PAYLOADS[sizeName];

  const headers = buildHeaders(target, { responseSize: 'small' });  // Small response, focus on request

  // Build payload with large prompt
  const model = target.model || 'gpt-4';
  const payload = JSON.stringify({
    model: model,
    messages: [{ role: 'user', content: `Summarize this text: ${payloadData.content}` }],
  });

  const start = Date.now();
  const res = http.post(`${target.url}${target.path}`, payload, {
    headers: headers,
    tags: { target: target.id, size: sizeName },
    timeout: '30s',
  });
  const duration = Date.now() - start;

  // Track metrics
  sizeLatency[sizeName].add(duration);
  sizeRequests[sizeName].add(1);
  totalRequests.add(1);

  const success = check(res, {
    'status 200': (r) => r.status === 200,
    'has choices': (r) => {
      try {
        return JSON.parse(r.body).choices?.length > 0;
      } catch {
        return false;
      }
    },
  });

  sizeSuccess[sizeName].add(success);
}

export function handleSummary(data) {
  const results = {};

  for (const sizeName of Object.keys(REQUEST_SIZES)) {
    const latencyMetric = data.metrics[`request_size_latency_${sizeName}`];
    const requestsMetric = data.metrics[`request_size_requests_${sizeName}`];
    const successMetric = data.metrics[`request_size_success_${sizeName}`];

    if (requestsMetric?.values?.count > 0) {
      results[sizeName] = {
        requests: requestsMetric.values.count,
        request_bytes: REQUEST_SIZES[sizeName].bytes,
        p50: latencyMetric?.values?.['p(50)'] || 0,
        p95: latencyMetric?.values?.['p(95)'] || 0,
        p99: latencyMetric?.values?.['p(99)'] || 0,
        avg: latencyMetric?.values?.avg || 0,
        success_rate: successMetric?.values?.rate || 0,
      };
    }
  }

  const total = data.metrics.request_size_total_requests?.values?.count || 0;
  const durationSec = parseInt(DURATION);

  let summary = `
${'='.repeat(80)}
  REQUEST SIZE RESULTS (Large Prompts) - ${target.name}
${'='.repeat(80)}

  Configuration:
    Sizes:          ${SIZE === 'all' ? Object.keys(REQUEST_SIZES).join(', ') : SIZE}
    Target RPS:     ${RPS}
    Duration:       ${DURATION}

  Results by Request Size:
    Size       | Bytes  | Requests |   p50   |   p95   |   p99   | Success
    -----------|--------|----------|---------|---------|---------|--------
`;

  for (const [sizeName, config] of Object.entries(REQUEST_SIZES)) {
    const r = results[sizeName];
    if (r) {
      const successPct = (r.success_rate * 100).toFixed(1);
      summary += `    ${sizeName.padEnd(10)} | ${String(config.bytes).padStart(6)} | ${String(r.requests).padStart(8)} | ${r.p50.toFixed(1).padStart(5)}ms | ${r.p95.toFixed(1).padStart(5)}ms | ${r.p99.toFixed(1).padStart(5)}ms | ${successPct.padStart(5)}%\n`;
    }
  }

  summary += `
  Total Requests: ${total}
  Achieved RPS:   ${Math.round(total / durationSec)}

${'='.repeat(80)}
`;

  // Build headline
  const minP95 = results.minimal?.p95 || 0;
  const longP95 = results.long?.p95 || 0;
  let headline;
  if (results.minimal && results.long) {
    headline = `${target.name}: minimal=${minP95.toFixed(1)}ms, 64KB=${longP95.toFixed(1)}ms p95`;
  } else {
    const first = Object.entries(results)[0];
    headline = first ? `${target.name}: ${first[0]}=${first[1].p95.toFixed(1)}ms p95` : `${target.name}: no data`;
  }

  summary += `  HEADLINE: ${headline}\n${'='.repeat(80)}\n`;

  console.log(summary);

  const jsonResults = {
    test_name: 'request_size',
    target: target.id,
    target_name: target.name,
    dimension: 'request_size',
    timestamp: new Date().toISOString(),
    config: {
      sizes: SIZE === 'all' ? Object.keys(REQUEST_SIZES) : [SIZE],
      target_rps: RPS,
      duration: DURATION,
    },
    results: results,
    summary: {
      total_requests: total,
      achieved_rps: Math.round(total / durationSec),
      headline: headline,
    },
  };

  return {
    stdout: summary,
    [`results/request_size_${target.id}.json`]: JSON.stringify(jsonResults, null, 2),
  };
}
