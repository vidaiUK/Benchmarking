#!/bin/bash
# run_benchmark.sh - Main entry point for VidaiServer benchmarks
#
# QUICK START:
#   ./run_benchmark.sh sanity        # Quick smoke test (5 min)
#   ./run_benchmark.sh throughput    # Latency curve across RPS levels (~60 min)
#   ./run_benchmark.sh chaos         # Resilience under error injection (~30 min)
#   ./run_benchmark.sh all           # Full suite (~2 hours)
#
# All modes test: Baseline + VidaiServer L1/L2/L3 + LiteLLM + Bifrost + Portkey

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Source environment files if they exist
if [ -f "$SCRIPT_DIR/configs/env/admin.env" ]; then
    source "$SCRIPT_DIR/configs/env/admin.env"
fi
if [ -f "$SCRIPT_DIR/configs/env/enterprise.env" ]; then
    source "$SCRIPT_DIR/configs/env/enterprise.env"
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

MODE="${1:-help}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
RESULTS_DIR="results/$TIMESTAMP"

# Detect platform
if [[ "$OSTYPE" == "darwin"* ]]; then
    PLATFORM="mac"
    VIDAI_BIN="./bin/vidai_server_darwin"
elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
    PLATFORM="linux"
    VIDAI_BIN="./bin/vidai_server_linux"
else
    PLATFORM="linux"
    VIDAI_BIN="./bin/vidai_server_linux"
fi

# Create results directory
mkdir -p "$RESULTS_DIR"

# Collect system info
if [ -f "./scripts/collect_system_info.sh" ]; then
    ./scripts/collect_system_info.sh > "$RESULTS_DIR/system_info.json" 2>/dev/null || true
fi

echo "=============================================="
echo "  VidaiServer Benchmark Suite v2"
echo "=============================================="
echo ""
echo "Timestamp: $TIMESTAMP"
echo "Platform:  $PLATFORM"
echo "Results:   $RESULTS_DIR/"
echo ""

# All targets to test
ALL_TARGETS="baseline vidai_layer1 vidai_layer2 vidai_layer3 litellm bifrost portkey"

# ============================================
# HELPER: Check services are running
# ============================================
check_services() {
    echo -n "Checking services... "

    if ! curl -sf http://localhost:8100/health > /dev/null 2>&1; then
        echo -e "${RED}VidaiMock not running${NC}"
        echo "Run: ./scripts/start_services.sh $PLATFORM competitors"
        exit 1
    fi

    if ! docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
        echo -e "${RED}PostgreSQL not running${NC}"
        echo "Run: ./scripts/start_services.sh $PLATFORM competitors"
        exit 1
    fi

    echo -e "${GREEN}OK${NC}"
}

# ============================================
# PREFLIGHT: Verify all proxies return VidaiMock responses
# Uses SAME code path as benchmark (k6 + stepwise.js)
# ============================================
run_preflight() {
    echo -e "${BLUE}=== PREFLIGHT: Verifying VidaiMock Integration ===${NC}"
    echo "Uses exact same code path as benchmark (k6 scenarios)"
    echo ""

    check_services

    # Run preflight using SAME run_all_targets as benchmark
    # PREFLIGHT=1 makes stepwise.js log full response and verify VidaiMock signature
    run_all_targets "throughput/stepwise.js" "preflight" -e "PREFLIGHT=1"

    echo ""
    echo -e "${GREEN}PREFLIGHT COMPLETE${NC}"
    echo "Sample responses logged above. Check for '✓ PREFLIGHT PASSED' for each target."
    echo "Results saved to: $RESULTS_DIR/preflight_*.json"
    echo ""
}

# ============================================
# HELPER: Start VidaiServer with a specific layer config
# ============================================
start_vidai_layer() {
    local layer="$1"

    pkill -f vidai_server 2>/dev/null || true
    sleep 2

    case "$layer" in
        1)
            rm -f data/vidai-layer1.db* 2>/dev/null || true
            unset VIDAI_POSTGRES_URL
            nohup "$VIDAI_BIN" run --config configs/vidai/config.layer1-base.yaml > "$RESULTS_DIR/vidai_layer${layer}.log" 2>&1 &
            ;;
        2)
            rm -f data/vidai-layer2.db* 2>/dev/null || true
            unset VIDAI_POSTGRES_URL
            nohup "$VIDAI_BIN" run --config configs/vidai/config.layer2-guardrails.yaml > "$RESULTS_DIR/vidai_layer${layer}.log" 2>&1 &
            ;;
        3)
            rm -f data/vidai-layer3.db* 2>/dev/null || true
            export VIDAI_POSTGRES_URL="postgres://postgres:postgres@localhost:5433/vidai_benchmark"
            docker exec benchmark-postgres psql -U postgres -c "DROP DATABASE IF EXISTS vidai_benchmark; CREATE DATABASE vidai_benchmark;" 2>/dev/null || true
            nohup "$VIDAI_BIN" run --config configs/vidai/config.layer3-enterprise.yaml > "$RESULTS_DIR/vidai_layer${layer}.log" 2>&1 &
            ;;
    esac

    # Wait for VidaiServer to be healthy (up to 30 seconds)
    echo -n "  Waiting for VidaiServer L${layer} to be healthy... "
    local ready=false
    for i in {1..30}; do
        if curl -sf http://localhost:3000/admin/health -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" > /dev/null 2>&1; then
            ready=true
            break
        fi
        sleep 1
    done

    if [ "$ready" = true ]; then
        echo -e "${GREEN}ready${NC}"
    else
        echo -e "${RED}FAILED${NC}"
        echo "  Check logs: $RESULTS_DIR/vidai_layer${layer}.log"
        tail -10 "$RESULTS_DIR/vidai_layer${layer}.log" 2>/dev/null || true
        exit 1
    fi

    # Create test key
    curl -sf -X POST http://localhost:3000/admin/keys \
        -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" \
        -H "Content-Type: application/json" \
        -d '{"key":"sk-test-key","owner":"benchmark","role":"user"}' > /dev/null 2>&1 || true
}

# ============================================
# HELPER: Stop VidaiServer
# ============================================
stop_vidai() {
    pkill -f vidai_server 2>/dev/null || true
    sleep 2
}

# ============================================
# HELPER: Run k6 test for a single target
# ============================================
run_k6_test() {
    local scenario="$1"
    local target="$2"
    local output_name="$3"
    shift 3
    local extra_args=("$@")

    echo -e "${YELLOW}Testing: $output_name${NC}"

    # Run k6 and capture output
    # --out json captures per-request raw data for detailed analysis
    k6 run \
        --out "json=$RESULTS_DIR/${output_name}_raw.json" \
        -e PLATFORM="$PLATFORM" \
        -e TARGET="$target" \
        "${extra_args[@]}" \
        "k6/scenarios/${scenario}" 2>&1 | tee "$RESULTS_DIR/${output_name}.log"

    # Move any JSON results to results directory
    mv results/*.json "$RESULTS_DIR/" 2>/dev/null || true

    sleep 3  # Recovery between tests
}

# ============================================
# HELPER: Run test across all targets
# ============================================
run_all_targets() {
    local scenario="$1"
    local mode_name="$2"
    shift 2
    local extra_args=("$@")

    local count=1
    local total=7

    # 1. Baseline (VidaiMock direct)
    echo ""
    echo -e "${GREEN}[$count/$total] Baseline (VidaiMock direct)${NC}"
    run_k6_test "$scenario" "baseline" "${mode_name}_baseline" "${extra_args[@]}"
    ((count++))

    # 2-4. VidaiServer Layers
    for layer in 1 2 3; do
        echo ""
        echo -e "${GREEN}[$count/$total] VidaiServer Layer $layer${NC}"
        start_vidai_layer $layer
        # Use vidai_layer1/2/3 as target so k6 produces unique JSON files
        run_k6_test "$scenario" "vidai_layer${layer}" "${mode_name}_vidai_layer${layer}" "${extra_args[@]}"
        ((count++))
    done

    stop_vidai

    # 5-7. Competitors
    for target in litellm bifrost portkey; do
        echo ""
        echo -e "${GREEN}[$count/$total] $target${NC}"
        run_k6_test "$scenario" "$target" "${mode_name}_${target}" "${extra_args[@]}"
        ((count++))
    done
}

# ============================================
# MODE: sanity
# Quick smoke test - validates all dimensions work
# ============================================
run_sanity() {
    echo -e "${BLUE}=== SANITY: Quick Validation of All Dimensions ===${NC}"
    echo "Tests: basic request, response sizes, latency injection, chaos, streaming, tools"
    echo "Duration: ~5 minutes"
    echo ""

    check_services

    run_all_targets "sanity.js" "sanity"

    generate_summary "sanity"
}

# ============================================
# MODE: throughput
# Latency curve across RPS levels (200->12K)
# ============================================
run_throughput() {
    local max_rps="${MAX_RPS:-12000}"

    echo -e "${BLUE}=== THROUGHPUT: Latency & Errors at Each RPS Level ===${NC}"
    echo "Tests RPS levels from 500 to $max_rps"
    echo "Duration: ~60 minutes"
    echo ""

    check_services

    run_all_targets "throughput/stepwise.js" "throughput" -e "MAX_RPS=$max_rps"

    generate_summary "throughput"
}

# ============================================
# MODE: chaos
# Resilience under error injection
# ============================================
run_chaos() {
    local chaos_rate="${CHAOS_RATE:-10}"
    local rps="${CHAOS_RPS:-500}"
    local duration="${CHAOS_DURATION:-60s}"

    echo -e "${BLUE}=== CHAOS: Resilience Under Error Injection ===${NC}"
    echo "Injecting $chaos_rate% errors at $rps RPS for $duration"
    echo ""
    echo -e "${CYAN}NOTE: Errors are classified into:${NC}"
    echo "  - Expected: HTTP 500 with 'Simulated' body (chaos injection)"
    echo "  - Unexpected: Any other error (real problem)"
    echo ""

    check_services

    run_all_targets "chaos/resilience.js" "chaos" \
        -e "CHAOS_RATE=$chaos_rate" \
        -e "RPS=$rps" \
        -e "DURATION=$duration"

    generate_summary "chaos"
}

# ============================================
# MODE: quick
# Quick test - sanity + limited throughput
# ============================================
run_quick() {
    echo -e "${BLUE}=== QUICK: Fast Validation (~15 min) ===${NC}"
    echo ""

    # Run sanity first
    run_sanity

    # Then limited throughput
    echo ""
    echo "Running limited throughput test (500-3000 RPS)..."
    MAX_RPS=3000 run_throughput
}

# ============================================
# MODE: payloads
# Response payload size testing
# ============================================
run_payloads() {
    local rps="${PAYLOAD_RPS:-5000}"
    local duration="${PAYLOAD_DURATION:-30s}"

    echo -e "${BLUE}=== PAYLOAD SIZE: Response Size Impact ===${NC}"
    echo "Testing small/medium/large response sizes at $rps RPS"
    echo ""

    check_services

    # Isolated sizes first
    for size in small medium large; do
        run_all_targets "payloads/size_matrix.js" "payload_${size}" \
            -e "MODE=isolated" \
            -e "SIZE=$size" \
            -e "RPS=$rps" \
            -e "DURATION=$duration"
    done

    # Mixed distribution (chat-heavy)
    run_all_targets "payloads/size_matrix.js" "payload_mixed" \
        -e "MODE=mixed" \
        -e "DISTRIBUTION=chat" \
        -e "RPS=$rps" \
        -e "DURATION=$duration"

    generate_summary "payloads"
}

# ============================================
# MODE: request_size
# Large prompt testing
# ============================================
run_request_size() {
    local rps="${REQUEST_RPS:-5000}"
    local duration="${REQUEST_DURATION:-30s}"

    echo -e "${BLUE}=== REQUEST SIZE: Large Prompt Impact ===${NC}"
    echo "Testing minimal/chat/document/long prompts at $rps RPS"
    echo ""

    check_services

    run_all_targets "payloads/request_size.js" "request_size" \
        -e "SIZE=all" \
        -e "RPS=$rps" \
        -e "DURATION=$duration"

    generate_summary "request_size"
}

# ============================================
# MODE: latency
# Backend latency simulation
# ============================================
run_latency() {
    echo -e "${BLUE}=== LATENCY: Backend Latency Simulation ===${NC}"
    echo "Testing with fast (200ms) and slow (500ms) backend latency"
    echo ""

    check_services

    for profile in fast slow; do
        run_all_targets "realistic/latency.js" "latency_${profile}" \
            -e "LATENCY=$profile"
    done

    generate_summary "latency"
}

# ============================================
# MODE: streaming
# SSE streaming tests
# ============================================
run_streaming() {
    local rps="${STREAMING_RPS:-5000}"
    local duration="${STREAMING_DURATION:-60s}"

    echo -e "${BLUE}=== STREAMING: SSE Response Testing ===${NC}"
    echo "Testing streaming at $rps RPS for $duration"
    echo ""

    check_services

    run_all_targets "realistic/streaming.js" "streaming" \
        -e "RPS=$rps" \
        -e "DURATION=$duration"

    generate_summary "streaming"
}

# ============================================
# MODE: tools
# Function/tool calling tests
# ============================================
run_tools() {
    local rps="${TOOLS_RPS:-5000}"
    local duration="${TOOLS_DURATION:-60s}"

    echo -e "${BLUE}=== TOOLS: Function Calling Testing ===${NC}"
    echo "Testing tool calling at $rps RPS for $duration"
    echo ""

    check_services

    run_all_targets "tools/function_calling.js" "tools" \
        -e "RPS=$rps" \
        -e "DURATION=$duration"

    generate_summary "tools"
}

# ============================================
# MODE: bursty
# Traffic pattern tests
# ============================================
run_bursty() {
    echo -e "${BLUE}=== BURSTY: Traffic Pattern Testing ===${NC}"
    echo "Testing spike, wave, and staircase patterns"
    echo ""

    check_services

    for pattern in spike wave staircase; do
        run_all_targets "bursty/patterns.js" "bursty_${pattern}" \
            -e "PATTERN=$pattern"
    done

    generate_summary "bursty"
}

# ============================================
# MODE: all
# Full benchmark suite
# ============================================
run_all() {
    echo -e "${BLUE}=== FULL BENCHMARK SUITE ===${NC}"
    echo "Estimated duration: ~2-3 hours"
    echo ""

    run_sanity
    echo ""
    run_throughput
    echo ""
    run_payloads
    echo ""
    run_streaming
    echo ""
    run_tools
    echo ""
    run_latency
    echo ""
    run_bursty
    echo ""
    run_chaos
}

# ============================================
# HELPER: Generate summary
# ============================================
generate_summary() {
    local mode="$1"

    echo ""
    echo "=============================================="
    echo -e "${GREEN}  $mode COMPLETE${NC}"
    echo "=============================================="
    echo ""
    echo "Results saved to: $RESULTS_DIR/"
    echo ""

    # Generate charts
    if [ -f "scripts/generate_blog_charts.py" ]; then
        echo "Generating charts..."
        python3 scripts/generate_blog_charts.py "$RESULTS_DIR" 2>/dev/null || \
            echo -e "${YELLOW}Chart generation skipped (install: pip install matplotlib)${NC}"
    fi

    # Generate analysis report
    if [ -f "scripts/analyze_results.py" ]; then
        echo "Generating analysis..."
        python3 scripts/analyze_results.py "$RESULTS_DIR" 2>/dev/null || true
    fi

    # Show quick summary table
    echo ""
    echo "Quick Summary:"
    echo "----------------------------------------"
    for f in "$RESULTS_DIR"/${mode}_*.json "$RESULTS_DIR"/*.json; do
        [ -f "$f" ] || continue
        name=$(basename "$f" .json)
        # Try to extract status/headline from various JSON structures
        summary=$(python3 -c "
import json
import sys
try:
    d = json.load(open('$f'))
    # For sanity tests: show passed/failed/status
    if 'passed' in d and 'failed' in d:
        status = d.get('status', 'UNKNOWN')
        passed = d.get('passed', 0)
        failed = d.get('failed', 0)
        print(f'{passed}/{passed+failed} checks - {status}')
    # For throughput/chaos: show headline
    elif 'headline' in d:
        print(d['headline'])
    elif 'summary' in d and 'headline' in d['summary']:
        print(d['summary']['headline'])
    else:
        print('Completed')
except Exception as e:
    print('N/A')
" 2>/dev/null || echo "N/A")
        echo "  $name: $summary"
    done
    echo "----------------------------------------"
    echo ""
}

# ============================================
# MAIN SWITCH
# ============================================
case "$MODE" in
    preflight)
        run_preflight
        ;;

    sanity)
        run_sanity
        ;;

    throughput)
        run_preflight
        run_throughput
        ;;

    payloads)
        run_preflight
        run_payloads
        ;;

    request_size)
        run_preflight
        run_request_size
        ;;

    latency)
        run_preflight
        run_latency
        ;;

    streaming)
        run_preflight
        run_streaming
        ;;

    tools)
        run_preflight
        run_tools
        ;;

    bursty)
        run_preflight
        run_bursty
        ;;

    chaos)
        run_preflight
        run_chaos
        ;;

    quick)
        run_preflight
        run_quick
        ;;

    all)
        run_preflight
        run_all
        ;;

    help|--help|-h|"")
        echo "Usage: $0 <mode>"
        echo ""
        echo "Benchmark Modes:"
        echo "  preflight     Verify all proxies use VidaiMock            [~2 min]"
        echo "  sanity        Quick smoke test - all dimensions           [~5 min]"
        echo "  throughput    Preflight + latency/errors at each RPS      [~60 min]"
        echo "  payloads      Response payload sizes (small/med/large)    [~15 min]"
        echo "  request_size  Large prompt handling                       [~10 min]"
        echo "  latency       Backend latency simulation (200ms/500ms)    [~10 min]"
        echo "  streaming     SSE streaming responses                     [~5 min]"
        echo "  tools         Function/tool calling                       [~5 min]"
        echo "  bursty        Traffic patterns (spike/wave/staircase)     [~20 min]"
        echo "  chaos         Resilience under error injection            [~30 min]"
        echo "  quick         Preflight + sanity + limited throughput     [~15 min]"
        echo "  all           Full benchmark suite                        [~2-3 hours]"
        echo ""
        echo "Targets tested: Baseline + VidaiServer L1/L2/L3 + LiteLLM + Bifrost + Portkey"
        echo ""
        echo "Environment variables:"
        echo "  MAX_RPS          Max RPS for throughput tests (default: 12000)"
        echo "  PAYLOAD_RPS      RPS for payload tests (default: 5000)"
        echo "  STREAMING_RPS    RPS for streaming tests (default: 5000)"
        echo "  TOOLS_RPS        RPS for tool calling tests (default: 5000)"
        echo "  CHAOS_RATE       Error injection % for chaos (default: 10)"
        echo "  CHAOS_RPS        RPS for chaos tests (default: 500)"
        echo ""
        echo "Before running:"
        echo "  1. ./scripts/setup.sh"
        echo "  2. source configs/env/enterprise.env && source configs/env/admin.env"
        echo "  3. ./scripts/start_services.sh $PLATFORM competitors"
        echo "  4. ./scripts/validate_vidaimock.sh all    # Validate VidaiMock"
        echo ""
        echo "Example:"
        echo "  ./run_benchmark.sh sanity          # Quick validation"
        echo "  ./run_benchmark.sh throughput      # Full throughput test"
        echo "  MAX_RPS=5000 ./run_benchmark.sh throughput  # Limited RPS"
        echo ""
        exit 0
        ;;

    *)
        echo -e "${RED}Unknown mode: $MODE${NC}"
        echo "Run '$0 help' for usage information."
        exit 1
        ;;
esac

echo ""
echo "=============================================="
echo -e "${GREEN}All benchmarks complete!${NC}"
echo "=============================================="
echo ""
echo "Results: $RESULTS_DIR/"
echo ""
