#!/bin/bash
# sanity.sh - Test all benchmark services are working correctly
# Run this after start_services.sh to verify everything is configured
#
# Usage:
#   ./scripts/sanity.sh mac        # Test on Mac
#   ./scripts/sanity.sh linux      # Test on Linux

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Parse platform argument
PLATFORM="${1:-}"
if [ -z "$PLATFORM" ]; then
    echo "Error: Platform required"
    echo "Usage: ./scripts/sanity.sh <mac|linux>"
    exit 1
fi

if [ "$PLATFORM" != "mac" ] && [ "$PLATFORM" != "linux" ]; then
    echo "Error: Platform must be 'mac' or 'linux'"
    exit 1
fi

# Determine the host address for Portkey header
# On Mac: host.docker.internal (Docker Desktop handles it)
# On Linux with host mode: localhost (containers share host network)
if [ "$PLATFORM" == "linux" ]; then
    PORTKEY_HOST="localhost"
else
    PORTKEY_HOST="host.docker.internal"
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo "=============================================="
echo "  Sanity Test - All Services ($PLATFORM)"
echo "=============================================="
echo ""
echo "Portkey backend host: $PORTKEY_HOST"
echo ""

PASSED=0
FAILED=0

# 1. VidaiMock (backend)
echo "--- Backend ---"
echo -n "Testing VidaiMock health... "
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

# 2. PostgreSQL
echo -n "Testing PostgreSQL ready... "
if docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

echo ""
echo "--- Gateways ---"

# 3. VidaiServer
echo -n "Testing VidaiServer chat... "
if curl -sf -X POST http://localhost:3000/v1/chat/completions \
    -H "Authorization: Bearer sk-test-key" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":10}' > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

# 4. LiteLLM
echo -n "Testing LiteLLM health... "
if curl -sf http://localhost:4000/health -H "Authorization: Bearer sk-litellm-bench" > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

echo -n "Testing LiteLLM chat... "
if curl -sf -X POST http://localhost:4000/v1/chat/completions \
    -H "Authorization: Bearer sk-litellm-bench" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":10}' > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

# 5. Bifrost
echo -n "Testing Bifrost chat... "
if curl -sf -X POST http://localhost:8080/openai/v1/chat/completions \
    -H "Authorization: Bearer mock-key" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":10}' > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    ((FAILED++))
fi

# 6. Portkey
echo -n "Testing Portkey chat... "
if curl -sf -X POST http://localhost:8787/v1/chat/completions \
    -H "x-portkey-provider: openai" \
    -H "x-portkey-custom-host: http://$PORTKEY_HOST:8100/v1" \
    -H "Authorization: Bearer mock-key" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":10}' > /dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC}"
    ((PASSED++))
else
    echo -e "${RED}FAIL${NC}"
    echo "  Hint: Portkey uses x-portkey-custom-host header to route requests"
    echo "  Current backend: http://$PORTKEY_HOST:8100/v1"
    ((FAILED++))
fi

echo ""
echo "=============================================="
echo -e "  Results: ${GREEN}$PASSED passed${NC}, ${RED}$FAILED failed${NC}"
echo "=============================================="

if [ $FAILED -gt 0 ]; then
    echo ""
    echo -e "${RED}Some services failed. Check logs:${NC}"
    echo "  - VidaiMock: $ROOT_DIR/logs/vidaimock.log"
    echo "  - VidaiServer: $ROOT_DIR/logs/vidai_server.log"
    echo "  - Docker services: docker compose logs <service>"
    exit 1
fi

echo ""
echo -e "${GREEN}All services are ready for benchmarking!${NC}"
echo ""
echo "Run benchmarks with:"
echo "  ./run_benchmark.sh all      # Full benchmark suite"
echo "  ./run_benchmark.sh quick    # Quick comparison test"
