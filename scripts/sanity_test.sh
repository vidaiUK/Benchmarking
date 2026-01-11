#!/bin/bash
# sanity_test.sh - Quick validation that everything works
#
# Run this on Mac before deploying to Linux server to verify:
# - Docker images pull correctly
# - Configs are valid
# - Services start and respond
# - k6 can run a minimal test
#
# This does NOT run the full benchmark - just validates setup.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$ROOT_DIR"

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

echo "=============================================="
echo "  VidaiServer Benchmark - Sanity Test"
echo "=============================================="
echo ""

FAILED=0

# Helper function
check() {
    local name="$1"
    local cmd="$2"

    echo -n "  $name... "
    if eval "$cmd" > /dev/null 2>&1; then
        echo -e "${GREEN}OK${NC}"
        return 0
    else
        echo -e "${RED}FAILED${NC}"
        FAILED=$((FAILED + 1))
        return 1
    fi
}

# ============================================
# Phase 1: Prerequisites
# ============================================
echo -e "${BLUE}Phase 1: Prerequisites${NC}"
echo "----------------------------------------------"

check "Docker installed" "docker --version"
check "Docker running" "docker info"
check "k6 installed" "k6 version"
check "curl installed" "curl --version"
check "jq installed" "jq --version"

echo ""

# ============================================
# Phase 2: Config Files
# ============================================
echo -e "${BLUE}Phase 2: Config Files${NC}"
echo "----------------------------------------------"

check "VidaiMock clean.yaml" "test -f configs/vidaimock/clean.yaml"
check "VidaiMock realistic.yaml" "test -f configs/vidaimock/realistic.yaml"
check "VidaiServer layer1 config" "test -f configs/vidai/config.layer1-base.yaml"
check "VidaiServer layer2 config" "test -f configs/vidai/config.layer2-guardrails.yaml"
check "VidaiServer layer3 config" "test -f configs/vidai/config.layer3-enterprise.yaml"
check "VidaiServer seed config" "test -f configs/vidai/seed.benchmark.yaml"
check "LiteLLM config" "test -f configs/litellm/config.yaml"
check "k6 baseline script" "test -f k6/scenarios/baseline_direct.js"
check "k6 layered script" "test -f k6/scenarios/layered_test.js"
check "k6 payloads util" "test -f k6/utils/payloads.js"

echo ""

# ============================================
# Phase 3: Docker Images
# ============================================
echo -e "${BLUE}Phase 3: Docker Images (pulling if needed)${NC}"
echo "----------------------------------------------"

echo "  Pulling VidaiMock..."
if docker pull vidaiuk/vidaimock:latest > /dev/null 2>&1; then
    echo -e "  VidaiMock... ${GREEN}OK${NC}"
else
    echo -e "  VidaiMock... ${RED}FAILED${NC}"
    FAILED=$((FAILED + 1))
fi

echo "  Pulling PostgreSQL..."
if docker pull postgres:16-alpine > /dev/null 2>&1; then
    echo -e "  PostgreSQL... ${GREEN}OK${NC}"
else
    echo -e "  PostgreSQL... ${RED}FAILED${NC}"
    FAILED=$((FAILED + 1))
fi

echo "  Pulling LiteLLM..."
if docker pull ghcr.io/berriai/litellm:main-latest > /dev/null 2>&1; then
    echo -e "  LiteLLM... ${GREEN}OK${NC}"
else
    echo -e "  LiteLLM... ${YELLOW}FAILED (optional)${NC}"
    # Don't count as failure - LiteLLM is optional for sanity test
fi

echo "  Pulling Bifrost..."
if docker pull maximhq/bifrost:latest > /dev/null 2>&1; then
    echo -e "  Bifrost... ${GREEN}OK${NC}"
else
    echo -e "  Bifrost... ${YELLOW}FAILED (optional)${NC}"
    # Don't count as failure - Bifrost is optional for sanity test
fi

echo ""

# ============================================
# Phase 4: Start VidaiMock
# ============================================
echo -e "${BLUE}Phase 4: Start VidaiMock${NC}"
echo "----------------------------------------------"

# Stop any existing
docker stop benchmark-vidaimock 2>/dev/null || true
docker rm benchmark-vidaimock 2>/dev/null || true

echo "  Starting VidaiMock container..."
docker run -d \
    --name benchmark-vidaimock \
    -p 8100:8100 \
    -v "$(pwd)/configs/vidaimock:/config:ro" \
    vidaiuk/vidaimock:latest \
    --port 8100 --config-dir /config --mode benchmark > /dev/null 2>&1

# Wait for health
echo -n "  Waiting for VidaiMock health..."
for i in {1..30}; do
    if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
        echo -e " ${GREEN}OK${NC}"
        break
    fi
    if [ $i -eq 30 ]; then
        echo -e " ${RED}TIMEOUT${NC}"
        FAILED=$((FAILED + 1))
    fi
    sleep 1
done

echo ""

# ============================================
# Phase 5: Test VidaiMock Endpoints
# ============================================
echo -e "${BLUE}Phase 5: Test VidaiMock Endpoints${NC}"
echo "----------------------------------------------"

echo -n "  Health endpoint... "
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${RED}FAILED${NC}"
    FAILED=$((FAILED + 1))
fi

echo -n "  Chat completions (non-streaming)... "
RESPONSE=$(curl -sf -X POST http://localhost:8100/v1/chat/completions \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer mock-key" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":5}' 2>/dev/null)

if echo "$RESPONSE" | jq -e '.choices[0].message.content' > /dev/null 2>&1; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${RED}FAILED${NC}"
    echo "    Response: $RESPONSE"
    FAILED=$((FAILED + 1))
fi

echo -n "  Chat completions (streaming)... "
STREAM_RESPONSE=$(curl -sf -N -X POST http://localhost:8100/v1/chat/completions \
    -H "Content-Type: application/json" \
    -H "Authorization: Bearer mock-key" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}],"max_tokens":5,"stream":true}' 2>/dev/null | head -1)

if echo "$STREAM_RESPONSE" | grep -q "data:"; then
    echo -e "${GREEN}OK${NC}"
else
    echo -e "${RED}FAILED${NC}"
    FAILED=$((FAILED + 1))
fi

echo ""

# ============================================
# Phase 6: Minimal k6 Test
# ============================================
echo -e "${BLUE}Phase 6: Minimal k6 Test (5 seconds)${NC}"
echo "----------------------------------------------"

echo "  Running k6 against VidaiMock directly..."
K6_OUTPUT=$(k6 run --quiet --duration 5s --vus 5 \
    -e BASE_URL=http://127.0.0.1:8100 \
    -e API_KEY=mock-key \
    k6/scenarios/baseline_direct.js 2>&1)

if echo "$K6_OUTPUT" | grep -q "http_reqs"; then
    echo -e "  k6 test... ${GREEN}OK${NC}"
    # Show brief summary
    echo "$K6_OUTPUT" | grep -E "(http_reqs|http_req_duration)" | head -5 | sed 's/^/    /'
else
    echo -e "  k6 test... ${RED}FAILED${NC}"
    echo "$K6_OUTPUT" | tail -10 | sed 's/^/    /'
    FAILED=$((FAILED + 1))
fi

echo ""

# ============================================
# Phase 7: Cleanup
# ============================================
echo -e "${BLUE}Phase 7: Cleanup${NC}"
echo "----------------------------------------------"

echo "  Stopping VidaiMock..."
docker stop benchmark-vidaimock > /dev/null 2>&1 || true
docker rm benchmark-vidaimock > /dev/null 2>&1 || true
echo -e "  Cleanup... ${GREEN}OK${NC}"

echo ""

# ============================================
# Summary
# ============================================
echo "=============================================="
if [ $FAILED -eq 0 ]; then
    echo -e "  ${GREEN}SANITY TEST PASSED${NC}"
    echo "=============================================="
    echo ""
    echo "All checks passed. The benchmark suite is ready."
    echo ""
    echo "Next steps:"
    echo "  1. Build VidaiServer for Linux:"
    echo "     cross build --release --features enterprise --target x86_64-unknown-linux-gnu"
    echo "     cp target/x86_64-unknown-linux-gnu/release/vidai_server testing/real_benchmark_v2/bin/"
    echo ""
    echo "  2. Copy folder to remote server:"
    echo "     scp -r testing/real_benchmark_v2 user@server:~/"
    echo ""
    echo "  3. On remote server:"
    echo "     cd real_benchmark_v2"
    echo "     ./scripts/setup.sh"
    echo "     ./scripts/preflight.sh"
    echo "     ./run_benchmark.sh layered"
    exit 0
else
    echo -e "  ${RED}SANITY TEST FAILED ($FAILED issues)${NC}"
    echo "=============================================="
    echo ""
    echo "Please fix the issues above before proceeding."
    exit 1
fi
