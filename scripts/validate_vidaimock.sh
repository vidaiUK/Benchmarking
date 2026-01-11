#!/bin/bash
# validate_vidaimock.sh - Validate VidaiMock configuration before benchmarking
#
# Run all validations:   ./scripts/validate_vidaimock.sh all
# Run specific test:     ./scripts/validate_vidaimock.sh response-sizes
#
# This script MUST pass before running benchmarks on a new machine.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

VIDAIMOCK_URL="${VIDAIMOCK_URL:-http://localhost:8100}"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

pass() { echo -e "${GREEN}PASS${NC}: $1"; }
fail() { echo -e "${RED}FAIL${NC}: $1"; exit 1; }
warn() { echo -e "${YELLOW}WARN${NC}: $1"; }
info() { echo -e "$1"; }

# Check VidaiMock is running
check_health() {
    if ! curl -sf "$VIDAIMOCK_URL/health" > /dev/null 2>&1; then
        fail "VidaiMock not responding at $VIDAIMOCK_URL"
    fi
    pass "VidaiMock is healthy"
}

# Test: Response sizes via X-Response-Size header
test_response_sizes() {
    info "=== Testing Response Sizes ==="

    local payload='{"model":"gpt-4","messages":[{"role":"user","content":"test"}]}'

    # Small (default)
    local small_bytes=$(curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -d "$payload" | wc -c)
    if [ "$small_bytes" -lt 500 ] || [ "$small_bytes" -gt 2000 ]; then
        fail "Small response size unexpected: $small_bytes bytes (expected 500-2000)"
    fi
    pass "Small response: $small_bytes bytes"

    # Medium
    local medium_bytes=$(curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Response-Size: medium" \
        -d "$payload" | wc -c)
    if [ "$medium_bytes" -lt 8000 ] || [ "$medium_bytes" -gt 15000 ]; then
        fail "Medium response size unexpected: $medium_bytes bytes (expected 8000-15000)"
    fi
    pass "Medium response: $medium_bytes bytes"

    # Large
    local large_bytes=$(curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Response-Size: large" \
        -d "$payload" | wc -c)
    if [ "$large_bytes" -lt 30000 ] || [ "$large_bytes" -gt 60000 ]; then
        fail "Large response size unexpected: $large_bytes bytes (expected 30000-60000)"
    fi
    pass "Large response: $large_bytes bytes"
}

# Test: Latency injection via X-Vidai-Latency header
test_latency() {
    info "=== Testing Latency Injection ==="

    local payload='{"model":"gpt-4","messages":[{"role":"user","content":"test"}]}'

    # 200ms latency
    local start=$(python3 -c "import time; print(int(time.time()*1000))")
    curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Vidai-Latency: 200" \
        -d "$payload" > /dev/null
    local end=$(python3 -c "import time; print(int(time.time()*1000))")
    local elapsed=$((end - start))

    if [ "$elapsed" -lt 180 ] || [ "$elapsed" -gt 300 ]; then
        fail "200ms latency test: actual ${elapsed}ms (expected 180-300ms)"
    fi
    pass "200ms latency: actual ${elapsed}ms"

    # 500ms latency
    start=$(python3 -c "import time; print(int(time.time()*1000))")
    curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Vidai-Latency: 500" \
        -d "$payload" > /dev/null
    end=$(python3 -c "import time; print(int(time.time()*1000))")
    elapsed=$((end - start))

    if [ "$elapsed" -lt 450 ] || [ "$elapsed" -gt 650 ]; then
        fail "500ms latency test: actual ${elapsed}ms (expected 450-650ms)"
    fi
    pass "500ms latency: actual ${elapsed}ms"
}

# Test: Chaos injection via X-Vidai-Chaos-Drop header
test_chaos() {
    info "=== Testing Chaos Injection ==="

    local payload='{"model":"gpt-4","messages":[{"role":"user","content":"test"}]}'

    # 100% drop - should always fail
    local status=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Vidai-Chaos-Drop: 100" \
        -d "$payload" 2>/dev/null)

    if [ "$status" != "500" ]; then
        fail "100% chaos drop: expected 500, got $status"
    fi
    pass "100% chaos drop returns 500"

    # 50% drop - test 50 requests, should see mix
    local success=0
    local fail_count=0
    for i in {1..50}; do
        if curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
            -H "Content-Type: application/json" \
            -H "X-Vidai-Chaos-Drop: 50" \
            -d "$payload" > /dev/null 2>&1; then
            ((success++))
        else
            ((fail_count++))
        fi
    done

    # Expect roughly 50% each (allow 30-70 range for small sample)
    if [ "$success" -lt 15 ] || [ "$success" -gt 35 ]; then
        warn "50% chaos drop: $success success, $fail_count fail (expected ~25 each, got unusual distribution)"
    else
        pass "50% chaos drop: $success success, $fail_count fail"
    fi

    # Verify error message contains "Simulated"
    local error_body=$(curl -s -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -H "X-Vidai-Chaos-Drop: 100" \
        -d "$payload" 2>/dev/null || true)
    if [[ "$error_body" != *"Simulated"* ]]; then
        warn "Chaos error body doesn't contain 'Simulated': $error_body"
    else
        pass "Chaos error body contains 'Simulated' for k6 detection"
    fi
}

# Test: Streaming responses
test_streaming() {
    info "=== Testing Streaming ==="

    local response=$(curl -sN -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"stream":true}' \
        --max-time 5 2>/dev/null | head -1)

    if [[ "$response" != data:* ]]; then
        fail "Streaming response should start with 'data:': got '$response'"
    fi
    pass "Streaming returns SSE format (data: prefix)"
}

# Test: Tool calling
test_tools() {
    info "=== Testing Tool Calling ==="

    local payload='{
        "model": "gpt-4",
        "messages": [{"role": "user", "content": "test"}],
        "tools": [{"type": "function", "function": {"name": "test_func", "parameters": {}}}]
    }'

    local response=$(curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -d "$payload")

    if [[ "$response" != *"tool_calls"* ]]; then
        fail "Tool calling response should contain 'tool_calls'"
    fi

    if [[ "$response" != *"test_func"* ]]; then
        fail "Tool calling response should contain function name 'test_func'"
    fi

    pass "Tool calling returns tool_calls with function name"
}

# Test: Token counts in response
test_token_counts() {
    info "=== Testing Token Counts ==="

    local payload='{"model":"gpt-4","messages":[{"role":"user","content":"test"}]}'

    local response=$(curl -sf -X POST "$VIDAIMOCK_URL/v1/chat/completions" \
        -H "Content-Type: application/json" \
        -d "$payload")

    local prompt_tokens=$(echo "$response" | python3 -c "import sys,json; print(json.load(sys.stdin)['usage']['prompt_tokens'])")
    local completion_tokens=$(echo "$response" | python3 -c "import sys,json; print(json.load(sys.stdin)['usage']['completion_tokens'])")
    local total_tokens=$(echo "$response" | python3 -c "import sys,json; print(json.load(sys.stdin)['usage']['total_tokens'])")

    if [ "$total_tokens" -ne $((prompt_tokens + completion_tokens)) ]; then
        fail "Token count mismatch: $prompt_tokens + $completion_tokens != $total_tokens"
    fi
    pass "Token counts: prompt=$prompt_tokens, completion=$completion_tokens, total=$total_tokens"
}

# Main
case "${1:-all}" in
    all)
        info "=============================================="
        info "  VidaiMock Validation Suite"
        info "=============================================="
        info ""
        check_health
        echo ""
        test_response_sizes
        echo ""
        test_latency
        echo ""
        test_chaos
        echo ""
        test_streaming
        echo ""
        test_tools
        echo ""
        test_token_counts
        echo ""
        info "=============================================="
        info "  ${GREEN}ALL TESTS PASSED${NC}"
        info "=============================================="
        ;;
    health)
        check_health
        ;;
    response-sizes)
        check_health
        test_response_sizes
        ;;
    latency)
        check_health
        test_latency
        ;;
    chaos)
        check_health
        test_chaos
        ;;
    streaming)
        check_health
        test_streaming
        ;;
    tools)
        check_health
        test_tools
        ;;
    tokens)
        check_health
        test_token_counts
        ;;
    *)
        echo "Usage: $0 {all|health|response-sizes|latency|chaos|streaming|tools|tokens}"
        exit 1
        ;;
esac
