/**
 * Request builder and helper functions for k6 benchmarks
 *
 * Centralizes request construction with VidaiMock header support
 */

import http from 'k6/http';
import { Rate, Trend, Counter } from 'k6/metrics';

// Custom metrics for error tracking
export const expectedErrors = new Counter('expected_errors');      // Chaos-injected errors (expected)
export const unexpectedErrors = new Counter('unexpected_errors');  // Real errors (unexpected)
export const successfulRequests = new Counter('successful_requests');
export const requestLatency = new Trend('request_latency', true);

/**
 * Build headers for a request
 *
 * @param {Object} target - Gateway target config
 * @param {Object} options - Optional headers
 * @param {string} options.responseSize - small, medium, large
 * @param {number} options.latencyMs - Artificial latency in ms
 * @param {number} options.jitter - Latency jitter (0-1)
 * @param {number} options.chaosDropPct - Error injection percentage (0-100)
 * @returns {Object} Headers object
 */
export function buildHeaders(target, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${target.key}`,
  };

  // Bifrost requires x-bf-eh- prefix to forward custom headers
  const isBifrost = target.id === 'bifrost';
  const headerPrefix = isBifrost ? 'x-bf-eh-' : '';

  // Add VidaiMock control headers
  if (options.responseSize) {
    headers[`${headerPrefix}X-Response-Size`] = options.responseSize;
  }

  if (options.latencyMs !== undefined) {
    headers[`${headerPrefix}X-Vidai-Latency`] = String(options.latencyMs);
  }

  if (options.jitter !== undefined) {
    headers[`${headerPrefix}X-Vidai-Jitter`] = String(options.jitter);
  }

  if (options.chaosDropPct !== undefined && options.chaosDropPct > 0) {
    headers[`${headerPrefix}X-Vidai-Chaos-Drop`] = String(options.chaosDropPct);
  }

  // Add gateway-specific headers (e.g., Portkey)
  if (target.customHeaders) {
    Object.assign(headers, target.customHeaders);
  }

  return headers;
}

/**
 * Build a basic chat completion payload
 *
 * @param {string} content - Message content
 * @param {Object} options - Optional payload fields
 * @param {boolean} options.stream - Enable streaming
 * @param {Array} options.tools - Tool definitions
 * @param {number} options.maxTokens - Max tokens
 * @param {string} options.model - Model override (e.g., 'ollama/gpt-4' for Bifrost)
 * @param {Object} options.target - Target config (will use target.model if set)
 * @returns {string} JSON payload
 */
export function buildPayload(content = 'Hi', options = {}) {
  // Use target.model if provided, then options.model, then default
  const model = options.target?.model || options.model || 'gpt-4';
  const payload = {
    model: model,
    messages: [{ role: 'user', content: content }],
  };

  if (options.stream) {
    payload.stream = true;
  }

  if (options.tools) {
    payload.tools = options.tools;
  }

  if (options.maxTokens) {
    payload.max_tokens = options.maxTokens;
  }

  return JSON.stringify(payload);
}

/**
 * Build a large prompt payload (for request size testing)
 *
 * @param {number} sizeBytes - Approximate size in bytes
 * @param {string} model - Model name (e.g., 'ollama/gpt-4' for Bifrost)
 * @returns {string} JSON payload
 */
export function buildLargePromptPayload(sizeBytes = 4000, model = 'gpt-4') {
  const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. ';
  const repeats = Math.ceil(sizeBytes / filler.length);
  const content = filler.repeat(repeats);

  return JSON.stringify({
    model: model,
    messages: [{ role: 'user', content: `Summarize: ${content}` }],
  });
}

/**
 * Build a tool calling payload
 *
 * @param {string} toolName - Name of the tool
 * @param {Object} target - Target config (will use target.model if set)
 * @returns {string} JSON payload
 */
export function buildToolPayload(toolName = 'get_weather', target = null) {
  const model = target?.model || 'gpt-4';
  return JSON.stringify({
    model: model,
    messages: [{ role: 'user', content: 'What is the weather?' }],
    tools: [{
      type: 'function',
      function: {
        name: toolName,
        description: 'Get weather for a location',
        parameters: {
          type: 'object',
          properties: {
            location: { type: 'string' },
          },
        },
      },
    }],
  });
}

/**
 * Make a request and track metrics correctly
 *
 * @param {Object} target - Gateway target config
 * @param {string} payload - Request payload
 * @param {Object} headers - Request headers
 * @param {Object} context - Request context for error tracking
 * @param {boolean} context.chaosEnabled - Whether chaos injection is active
 * @param {Object} tags - Metric tags
 * @returns {Object} Response object with parsed data
 */
export function makeRequest(target, payload, headers, context = {}, tags = {}) {
  const start = Date.now();

  const params = {
    headers: headers,
    tags: tags,
    timeout: '30s',
  };

  const res = http.post(`${target.url}${target.path}`, payload, params);
  const duration = Date.now() - start;

  // Track latency
  requestLatency.add(duration, tags);

  // Track errors correctly
  if (res.status === 200) {
    successfulRequests.add(1, tags);
    return {
      success: true,
      status: res.status,
      body: res.body,
      duration: duration,
      response: res,
    };
  }

  // Error occurred - classify it
  if (context.chaosEnabled && res.status === 500 && res.body && res.body.includes('Simulated')) {
    // Expected chaos error
    expectedErrors.add(1, tags);
    return {
      success: false,
      expected: true,
      status: res.status,
      body: res.body,
      duration: duration,
      response: res,
    };
  }

  // Unexpected error
  unexpectedErrors.add(1, tags);
  return {
    success: false,
    expected: false,
    status: res.status,
    body: res.body,
    duration: duration,
    response: res,
  };
}

/**
 * Parse response body to extract useful data
 */
export function parseResponse(body) {
  try {
    const data = JSON.parse(body);
    return {
      valid: true,
      hasChoices: data.choices && data.choices.length > 0,
      hasToolCalls: data.choices?.[0]?.message?.tool_calls?.length > 0,
      usage: data.usage || {},
      finishReason: data.choices?.[0]?.finish_reason,
    };
  } catch {
    return { valid: false };
  }
}

export default {
  buildHeaders,
  buildPayload,
  buildLargePromptPayload,
  buildToolPayload,
  makeRequest,
  parseResponse,
  expectedErrors,
  unexpectedErrors,
  successfulRequests,
  requestLatency,
};
