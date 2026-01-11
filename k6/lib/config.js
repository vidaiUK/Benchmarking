/**
 * Shared configuration for all k6 benchmark scenarios
 *
 * This module centralizes gateway configurations and common settings
 * to ensure consistency across all tests.
 */

// Platform detection: 'linux' or 'mac' (passed via -e PLATFORM=linux)
const PLATFORM = __ENV.PLATFORM || 'mac';
// On Linux with host networking, containers can access localhost directly
// On Mac, Docker uses host.docker.internal to reach the host
const DOCKER_HOST = PLATFORM === 'linux' ? 'localhost' : 'host.docker.internal';

// Gateway targets
export const GATEWAYS = {
  baseline: {
    url: 'http://127.0.0.1:8100',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Baseline (VidaiMock)',
  },
  vidai: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer',
  },
  // VidaiServer layers - each produces unique JSON output
  vidai_layer1: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer L1',
  },
  vidai_layer2: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer L2',
  },
  vidai_layer3: {
    url: 'http://127.0.0.1:3000',
    path: '/v1/chat/completions',
    key: 'sk-test-key',
    name: 'VidaiServer L3',
  },
  litellm: {
    url: 'http://127.0.0.1:4000',
    path: '/v1/chat/completions',
    key: 'sk-litellm-bench',
    name: 'LiteLLM',
  },
  bifrost: {
    url: 'http://127.0.0.1:8080',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Bifrost',
    model: 'ollama/gpt-4',  // Bifrost requires provider/model format matching config (ollama for Linux)
  },
  portkey: {
    url: 'http://127.0.0.1:8787',
    path: '/v1/chat/completions',
    key: 'mock-key',
    name: 'Portkey',
    customHeaders: {
      'x-portkey-provider': 'openai',
      'x-portkey-custom-host': `http://${DOCKER_HOST}:8100/v1`,
      // Forward VidaiMock control headers to backend (Portkey expects array syntax)
      'x-portkey-forward-headers': "['X-Response-Size', 'X-Vidai-Latency', 'X-Vidai-Jitter', 'X-Vidai-Chaos-Drop']",
    },
  },
};

// Response size configurations
export const RESPONSE_SIZES = {
  small: { header: 'small', approxBytes: 1000, approxTokens: 125 },
  medium: { header: 'medium', approxBytes: 11000, approxTokens: 2000 },
  large: { header: 'large', approxBytes: 42000, approxTokens: 8000 },
};

// Realistic LLM latencies (based on real-world observations)
export const LLM_LATENCIES = {
  fast: { ms: 150, jitter: 0.15, description: 'GPT-3.5, Claude Haiku' },
  medium: { ms: 400, jitter: 0.20, description: 'GPT-4-turbo, Claude Sonnet' },
  slow: { ms: 800, jitter: 0.25, description: 'GPT-4, Claude Opus' },
};

// Mixed payload distributions
export const PAYLOAD_DISTRIBUTIONS = {
  chat: { small: 70, medium: 25, large: 5, description: 'Chat applications' },
  code: { small: 20, medium: 60, large: 20, description: 'IDE assistants' },
  doc: { small: 10, medium: 30, large: 60, description: 'Document processing' },
  uniform: { small: 33, medium: 34, large: 33, description: 'Baseline comparison' },
};

// HTTP connection settings (optimized for high throughput)
export const HTTP_SETTINGS = {
  batch: 100,
  batchPerHost: 100,
  noConnectionReuse: false,
  noVUConnectionReuse: false,
  insecureSkipTLSVerify: true,
  userAgent: 'k6-benchmark/2.0',
};

/**
 * Get target gateway based on TARGET environment variable
 */
export function getTarget() {
  const targetName = __ENV.TARGET || 'vidai';
  const host = __ENV.HOST || '127.0.0.1';

  const target = GATEWAYS[targetName];
  if (!target) {
    throw new Error(`Unknown target: ${targetName}. Valid: ${Object.keys(GATEWAYS).join(', ')}`);
  }

  // Allow host override
  if (host !== '127.0.0.1') {
    target.url = target.url.replace('127.0.0.1', host);
    if (target.customHeaders && target.customHeaders['x-portkey-custom-host']) {
      target.customHeaders['x-portkey-custom-host'] =
        target.customHeaders['x-portkey-custom-host'].replace('host.docker.internal', host);
    }
  }

  return { ...target, id: targetName };
}

/**
 * Get response size based on header or random distribution
 */
export function getResponseSize(sizeOrDistribution) {
  if (typeof sizeOrDistribution === 'string' && RESPONSE_SIZES[sizeOrDistribution]) {
    return RESPONSE_SIZES[sizeOrDistribution];
  }

  if (typeof sizeOrDistribution === 'object') {
    // Distribution: { small: 70, medium: 25, large: 5 }
    const roll = Math.random() * 100;
    let cumulative = 0;
    for (const [size, pct] of Object.entries(sizeOrDistribution)) {
      cumulative += pct;
      if (roll < cumulative && RESPONSE_SIZES[size]) {
        return RESPONSE_SIZES[size];
      }
    }
    return RESPONSE_SIZES.small; // fallback
  }

  return RESPONSE_SIZES.small;
}

/**
 * Get LLM latency configuration
 */
export function getLatency(name) {
  return LLM_LATENCIES[name] || LLM_LATENCIES.medium;
}

export default {
  GATEWAYS,
  RESPONSE_SIZES,
  LLM_LATENCIES,
  PAYLOAD_DISTRIBUTIONS,
  HTTP_SETTINGS,
  getTarget,
  getResponseSize,
  getLatency,
};
