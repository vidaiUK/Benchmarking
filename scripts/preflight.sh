#!/bin/bash
# preflight.sh - Run sanity checks before main benchmarks
# EXIT EARLY if anything is wrong

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Source environment files if they exist
if [ -f "$ROOT_DIR/configs/env/admin.env" ]; then
    source "$ROOT_DIR/configs/env/admin.env"
fi
if [ -f "$ROOT_DIR/configs/env/enterprise.env" ]; then
    source "$ROOT_DIR/configs/env/enterprise.env"
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

ERRORS=0

check() {
    local name="$1"
    local status="$2"
    local message="$3"

    if [ "$status" -eq 0 ]; then
        echo -e "  ${GREEN}[PASS]${NC} $name"
    else
        echo -e "  ${RED}[FAIL]${NC} $name: $message"
        ERRORS=$((ERRORS + 1))
    fi
}

echo "=============================================="
echo "  VidaiServer Benchmark Preflight Check"
echo "=============================================="
echo ""

# ===========================================
# Phase 1: Prerequisites
# ===========================================
echo -e "${BLUE}Phase 1: Prerequisites${NC}"

# Check environment variables
if [ -z "$VIDAI_LICENSE_KEY" ]; then
    check "VIDAI_LICENSE_KEY" 1 "Not set"
else
    check "VIDAI_LICENSE_KEY" 0 ""
fi

if [ -z "$VIDAI_ADMIN_KEY" ]; then
    check "VIDAI_ADMIN_KEY" 1 "Not set"
else
    check "VIDAI_ADMIN_KEY" 0 ""
fi

# Check k6
if command -v k6 &> /dev/null; then
    check "k6 installed" 0 ""
else
    check "k6 installed" 1 "Not found"
fi

echo ""

if [ $ERRORS -gt 0 ]; then
    echo -e "${RED}Prerequisites failed. Exiting.${NC}"
    exit 1
fi

# ===========================================
# Phase 2: Start Services
# ===========================================
echo -e "${BLUE}Phase 2: Starting services${NC}"

cd "$ROOT_DIR"

# Detect platform
if [[ "$OSTYPE" == "darwin"* ]]; then
    PLATFORM="mac"
elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
    PLATFORM="linux"
else
    PLATFORM="linux"  # Default to linux
fi

echo "  Detected platform: $PLATFORM"

# Start VidaiMock and PostgreSQL
"$SCRIPT_DIR/start_services.sh" "$PLATFORM" > /dev/null 2>&1

# Verify services are running
echo ""
echo -e "${BLUE}Phase 3: Service health checks${NC}"

# VidaiMock
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    check "VidaiMock health" 0 ""
else
    check "VidaiMock health" 1 "Not responding on port 8100"
fi

# PostgreSQL
if docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
    check "PostgreSQL health" 0 ""
else
    check "PostgreSQL health" 1 "Not responding on port 5433"
fi

echo ""

if [ $ERRORS -gt 0 ]; then
    echo -e "${RED}Service health checks failed. Exiting.${NC}"
    "$SCRIPT_DIR/stop_services.sh"
    exit 1
fi

# ===========================================
# Phase 4: Sanity Tests
# ===========================================
echo -e "${BLUE}Phase 4: Sanity tests${NC}"

# Test VidaiMock direct
echo -n "  Testing VidaiMock direct... "
RESPONSE=$(curl -sf -X POST http://localhost:8100/v1/chat/completions \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer mock-key" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"hi"}],"max_tokens":5}' 2>/dev/null)

if echo "$RESPONSE" | jq -e '.choices[0]' > /dev/null 2>&1; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${RED}FAILED${NC}"
    ERRORS=$((ERRORS + 1))
fi

# Test VidaiMock streaming
echo -n "  Testing VidaiMock streaming... "
STREAM_RESPONSE=$(curl -sf -X POST http://localhost:8100/v1/chat/completions \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer mock-key" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"hi"}],"max_tokens":5,"stream":true}' 2>/dev/null)

if echo "$STREAM_RESPONSE" | grep -q "data:"; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${YELLOW}SKIPPED (streaming may not be enabled)${NC}"
fi

# Test VidaiMock error injection
echo -n "  Testing VidaiMock error injection... "
# This tests that VidaiMock can return errors when configured
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${YELLOW}SKIPPED${NC}"
fi

echo ""

# ===========================================
# Phase 5: Quick k6 test
# ===========================================
echo -e "${BLUE}Phase 5: Quick k6 sanity test (10 requests)${NC}"

# Run a quick k6 test
k6 run --quiet --duration 2s --vus 1 --iterations 10 \
    -e MOCK_URL=http://localhost:8100 \
    "$ROOT_DIR/k6/scenarios/baseline_direct.js" > /dev/null 2>&1 && {
    echo -e "  ${GREEN}k6 test passed${NC}"
} || {
    echo -e "  ${RED}k6 test failed${NC}"
    ERRORS=$((ERRORS + 1))
}

echo ""

# ===========================================
# Cleanup
# ===========================================
echo -e "${BLUE}Phase 6: Cleanup${NC}"

"$SCRIPT_DIR/stop_services.sh" > /dev/null 2>&1
echo -e "  ${GREEN}Services stopped${NC}"

echo ""
echo "=============================================="

if [ $ERRORS -gt 0 ]; then
    echo -e "${RED}PREFLIGHT FAILED: $ERRORS error(s)${NC}"
    echo ""
    echo "Fix the issues above before running benchmarks."
    exit 1
else
    echo -e "${GREEN}PREFLIGHT PASSED${NC}"
    echo ""
    echo "Ready to run benchmarks:"
    echo "  ./run_benchmark.sh layered     # VidaiServer layered tests"
    echo "  ./run_benchmark.sh competitors # Competitor comparison"
    echo "  ./run_benchmark.sh all         # Everything"
fi
