#!/bin/bash
# Binary search to find max RPS where p95 < 50ms
#
# Usage:
#   ./scripts/binary_search_max_rps.sh <target> [output_file]
#
# Example:
#   ./scripts/binary_search_max_rps.sh vidai results/maxrps50_vidai.json
#   ./scripts/binary_search_max_rps.sh baseline
#   ./scripts/binary_search_max_rps.sh litellm

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$ROOT_DIR"

TARGET="${1:-vidai}"
OUTPUT_FILE="${2:-}"
PLATFORM="${PLATFORM:-mac}"
HOST="${HOST:-127.0.0.1}"

# Binary search parameters
MIN_RPS=100
MAX_RPS=15000
PRECISION=250
DURATION=15
LATENCY_THRESHOLD=50
ERROR_THRESHOLD=0.05

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${BLUE}=== Binary Search: Max RPS @ ${LATENCY_THRESHOLD}ms p95 ===${NC}"
echo "Target: $TARGET"
echo "Range: $MIN_RPS - $MAX_RPS RPS"
echo "Precision: $PRECISION RPS"
echo "Latency threshold: ${LATENCY_THRESHOLD}ms"
echo ""

low=$MIN_RPS
high=$MAX_RPS
best_rps=0
best_p95=0
iteration=0
max_iterations=15
current_rps=$(( (low + high) / 2 ))

# Track if we've retried a failed high after warmup
retried_high=0

# Store all probe results for analysis
probes_json="["

# Keep searching until range is < PRECISION or max iterations
while [ $((high - low)) -gt $PRECISION ] && [ $iteration -lt $max_iterations ]; do
    iteration=$((iteration + 1))

    echo -e "${YELLOW}[$iteration] Testing $current_rps RPS...${NC}"

    # Run k6 probe and capture output with raw JSON for detailed analysis
    result=$(k6 run --quiet \
        --out "json=$RESULTS_DIR/probe_${TARGET}_${current_rps}_raw.json" \
        -e TARGET="$TARGET" \
        -e PLATFORM="$PLATFORM" \
        -e HOST="$HOST" \
        -e RPS="$current_rps" \
        -e DURATION="$DURATION" \
        k6/scenarios/single_rps_probe.js 2>&1) || {
        echo "  ERROR: k6 failed. Output:"
        echo "$result" | head -20
        echo ""
        echo "Retrying in 5 seconds..."
        sleep 5
        result=$(k6 run --quiet \
            --out "json=$RESULTS_DIR/probe_${TARGET}_${current_rps}_retry_raw.json" \
            -e TARGET="$TARGET" \
            -e PLATFORM="$PLATFORM" \
            -e HOST="$HOST" \
            -e RPS="$current_rps" \
            -e DURATION="$DURATION" \
            k6/scenarios/single_rps_probe.js 2>&1) || {
            echo "  ERROR: k6 failed again. Treating as FAIL."
            result='{"p95_ms": 999999, "error_rate": 1}'
        }
    }

    # Parse JSON result
    p95=$(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin)['p95_ms'])" 2>/dev/null || echo "999999")
    error_rate=$(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin)['error_rate'])" 2>/dev/null || echo "1")

    # Check if pass or fail
    pass_latency=$(python3 -c "print(1 if $p95 < $LATENCY_THRESHOLD else 0)")
    pass_errors=$(python3 -c "print(1 if $error_rate < $ERROR_THRESHOLD else 0)")

    # Store probe result
    passed="false"
    if [ "$pass_latency" = "1" ] && [ "$pass_errors" = "1" ]; then
        passed="true"
    fi
    [ "$iteration" -gt 1 ] && probes_json="$probes_json,"
    probes_json="$probes_json{\"iteration\":$iteration,\"rps\":$current_rps,\"p95_ms\":$p95,\"error_rate\":$error_rate,\"passed\":$passed}"

    if [ "$pass_latency" = "1" ] && [ "$pass_errors" = "1" ]; then
        echo -e "  ${GREEN}PASS${NC} - p95: ${p95}ms, errors: $(python3 -c "print(f'{$error_rate*100:.1f}%')")"
        best_rps=$current_rps
        best_p95=$p95
        low=$current_rps

        # Adaptive step: if p95 is far below threshold, jump more aggressively
        # ratio = how much headroom we have (1.0 = at threshold, 0.2 = 5x below)
        next_rps=$(python3 -c "
ratio = $p95 / $LATENCY_THRESHOLD
headroom = $high - $current_rps
if ratio < 0.3:
    # Very fast (p95 < 15ms), jump 75% toward high
    step = 0.75 * headroom
elif ratio < 0.5:
    # Fast (p95 < 25ms), jump 60% toward high
    step = 0.60 * headroom
elif ratio < 0.7:
    # Medium (p95 < 35ms), jump 45% toward high
    step = 0.45 * headroom
elif ratio < 0.85:
    # Getting close (p95 < 42.5ms), jump 30% toward high
    step = 0.30 * headroom
elif ratio < 0.95:
    # Close (p95 < 47.5ms), jump 15% toward high
    step = 0.15 * headroom
else:
    # Very close (p95 >= 47.5ms), tiny step 8%
    step = 0.08 * headroom
print(int($current_rps + max(step, $PRECISION)))
")
    else
        echo -e "  FAIL - p95: ${p95}ms, errors: $(python3 -c "print(f'{$error_rate*100:.1f}%')")"
        high=$current_rps

        # Adaptive step: if way over threshold, jump down more aggressively
        next_rps=$(python3 -c "
ratio = $p95 / $LATENCY_THRESHOLD
gap = $current_rps - $low
if ratio > 4:
    # Way over (p95 > 200ms), jump 80% down toward low
    step = 0.20 * gap
elif ratio > 2:
    # Over (p95 > 100ms), jump 60% down
    step = 0.40 * gap
elif ratio > 1.5:
    # Moderately over (p95 > 75ms), jump 50% down
    step = 0.50 * gap
elif ratio > 1.2:
    # Slightly over (p95 > 60ms), jump 35% down
    step = 0.65 * gap
else:
    # Just over threshold (p95 50-60ms), small step down
    step = 0.80 * gap
print(int($low + max(step, $PRECISION)))
")
    fi

    current_rps=$next_rps
    sleep 2  # Brief recovery
done

# Close probes array
probes_json="$probes_json]"

# After main search, retry the last failed high if we haven't already
# This catches cases where the first probe failed due to cold start
if [ "$best_rps" -gt 0 ] && [ "$high" -gt "$best_rps" ] && [ "$retried_high" -eq 0 ]; then
    echo ""
    echo -e "${YELLOW}[Retry] Re-testing $high RPS (was first failure, now warm)...${NC}"

    result=$(k6 run --quiet \
        --out "json=$RESULTS_DIR/probe_${TARGET}_${high}_warmretry_raw.json" \
        -e TARGET="$TARGET" \
        -e PLATFORM="$PLATFORM" \
        -e HOST="$HOST" \
        -e RPS="$high" \
        -e DURATION="$DURATION" \
        k6/scenarios/single_rps_probe.js 2>&1) || result='{"p95_ms": 999999, "error_rate": 1}'

    p95=$(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin)['p95_ms'])" 2>/dev/null || echo "999999")
    error_rate=$(echo "$result" | python3 -c "import sys,json; print(json.load(sys.stdin)['error_rate'])" 2>/dev/null || echo "1")

    pass_latency=$(python3 -c "print(1 if $p95 < $LATENCY_THRESHOLD else 0)")
    pass_errors=$(python3 -c "print(1 if $error_rate < $ERROR_THRESHOLD else 0)")

    if [ "$pass_latency" = "1" ] && [ "$pass_errors" = "1" ]; then
        echo -e "  ${GREEN}PASS${NC} - p95: ${p95}ms (cold start was the issue!)"
        best_rps=$high
        best_p95=$p95
    else
        echo -e "  FAIL - p95: ${p95}ms (confirmed failure)"
    fi
fi

# Final result
echo ""
echo "=============================================="
echo -e "${GREEN}RESULT: $TARGET${NC}"
echo "=============================================="
echo "Max RPS @ ${LATENCY_THRESHOLD}ms p95: $best_rps"
echo "p95 at max: ${best_p95}ms"
echo "Iterations: $iteration"
echo "=============================================="

# Save JSON if output file specified
if [ -n "$OUTPUT_FILE" ]; then
    cat > "$OUTPUT_FILE" << EOF
{
  "test_name": "max_rps_50ms",
  "target": "$TARGET",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "config": {
    "min_rps": $MIN_RPS,
    "max_rps": $MAX_RPS,
    "precision": $PRECISION,
    "latency_threshold_ms": $LATENCY_THRESHOLD,
    "error_threshold": $ERROR_THRESHOLD
  },
  "results": {
    "max_stable_rps": $best_rps,
    "p95_at_max_stable_ms": $best_p95
  },
  "iterations": $iteration,
  "probes": $probes_json,
  "headline": "$TARGET: $best_rps RPS @ ${best_p95}ms p95"
}
EOF
    echo "Saved to: $OUTPUT_FILE"
fi
