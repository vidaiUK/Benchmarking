#!/bin/bash
#
# Run accurate stepwise benchmarks by executing separate k6 tests per RPS level
#
# This gives TRUE per-step metrics by running isolated k6 processes.
# Results are combined into a single JSON file for chart generation.
#
# Usage:
#   ./scripts/run_stepwise_accurate.sh [targets]
#   ./scripts/run_stepwise_accurate.sh vidai              # Just VidaiServer
#   ./scripts/run_stepwise_accurate.sh vidai bifrost      # VidaiServer and Bifrost
#   ./scripts/run_stepwise_accurate.sh all                # All gateways
#

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BENCHMARK_DIR="$(dirname "$SCRIPT_DIR")"
cd "$BENCHMARK_DIR"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Configuration
RPS_STEPS=(500 1000 2000 3000 4000 5000 6000 8000 10000)
STEP_DURATION=20  # seconds per step
RECOVERY_TIME=3   # seconds between steps

# Parse arguments
if [ "$1" == "all" ]; then
    TARGETS="baseline vidai litellm bifrost portkey"
elif [ -n "$1" ]; then
    TARGETS="$@"
else
    TARGETS="vidai"
fi

# Results directory
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
RESULTS_DIR="results/stepwise_accurate_${TIMESTAMP}"
mkdir -p "$RESULTS_DIR"
mkdir -p results  # k6 writes here

echo -e "${BLUE}========================================${NC}"
echo -e "${BLUE}  ACCURATE STEPWISE BENCHMARK${NC}"
echo -e "${BLUE}========================================${NC}"
echo ""
echo "Targets:    $TARGETS"
echo "RPS Steps:  ${RPS_STEPS[*]}"
echo "Duration:   ${STEP_DURATION}s per step"
echo "Results:    $RESULTS_DIR"
echo ""

# Run tests for each target
for target in $TARGETS; do
    echo -e "${YELLOW}======================================${NC}"
    echo -e "${YELLOW}  Testing: $target${NC}"
    echo -e "${YELLOW}======================================${NC}"

    TARGET_RESULTS=()

    for rps in "${RPS_STEPS[@]}"; do
        echo ""
        echo -e "${BLUE}--- $target @ $rps RPS ---${NC}"

        # Run k6 test with raw JSON output for detailed analysis
        k6 run \
            --out "json=$RESULTS_DIR/${target}_${rps}_raw.json" \
            -e "TARGET=$target" \
            -e "RPS=$rps" \
            -e "DURATION=$STEP_DURATION" \
            k6/scenarios/single_rps_test.js 2>&1 | tee "$RESULTS_DIR/${target}_${rps}.log"

        # Collect result file
        RESULT_FILE="results/step_${target}_${rps}.json"
        if [ -f "$RESULT_FILE" ]; then
            mv "$RESULT_FILE" "$RESULTS_DIR/"
            TARGET_RESULTS+=("$RESULTS_DIR/step_${target}_${rps}.json")
            echo -e "${GREEN}  ✓ Saved: step_${target}_${rps}.json${NC}"
        else
            echo -e "${RED}  ✗ No result file generated${NC}"
        fi

        # Recovery time
        echo "  Waiting ${RECOVERY_TIME}s before next step..."
        sleep $RECOVERY_TIME
    done

    # Combine results for this target
    echo ""
    echo -e "${BLUE}Combining results for $target...${NC}"

    python3 - "$target" "$RESULTS_DIR" "${TARGET_RESULTS[@]}" << 'PYTHON_SCRIPT'
import json
import sys
from pathlib import Path
from datetime import datetime

target = sys.argv[1]
results_dir = Path(sys.argv[2])
result_files = sys.argv[3:]

target_names = {
    'vidai': 'VidaiServer',
    'litellm': 'LiteLLM',
    'bifrost': 'Bifrost',
    'portkey': 'Portkey',
    'baseline': 'Baseline (VidaiMock)',
}

steps = []
for rf in result_files:
    try:
        with open(rf) as f:
            data = json.load(f)
            steps.append(data)
    except Exception as e:
        print(f"  Warning: Could not read {rf}: {e}")

if not steps:
    print(f"  No results to combine for {target}")
    sys.exit(0)

# Sort by target RPS
steps.sort(key=lambda s: s.get('target_rps', 0))

# Find max stable step (last step with <5% errors)
stable_steps = [s for s in steps if s.get('stable', False)]
max_stable = stable_steps[-1] if stable_steps else None

# Find breaking point (first step with >=5% errors)
breaking_step = next((s for s in steps if not s.get('stable', True)), None)

# Peak metrics
peak_achieved = max(s.get('achieved_rps', 0) for s in steps)
peak_successful = max(s.get('successful_rps', 0) for s in steps)

# Generate headline
if max_stable:
    headline = f"{target_names.get(target, target)}: {peak_successful} RPS @ {max_stable.get('p95_ms', 0):.1f}ms p95"
else:
    headline = f"{target_names.get(target, target)}: UNSTABLE - All steps had >5% errors"

combined = {
    'test_name': 'stepwise_max_rps_accurate',
    'target': target,
    'target_name': target_names.get(target, target),
    'timestamp': datetime.now().isoformat(),
    'accurate_per_step': True,  # Flag indicating this is real per-step data
    'config': {
        'rps_steps': [s.get('target_rps') for s in steps],
        'step_duration_seconds': steps[0].get('duration', 20) if steps else 20,
    },
    'steps': steps,
    'summary': {
        'max_stable_rps': max_stable.get('achieved_rps') if max_stable else None,
        'p95_at_max_stable_ms': max_stable.get('p95_ms') if max_stable else None,
        'p99_at_max_stable_ms': max_stable.get('p99_ms') if max_stable else None,
        'breaking_point_rps': breaking_step.get('target_rps') if breaking_step else None,
        'peak_achieved_rps': peak_achieved,
        'peak_successful_rps': peak_successful,
        'headline': headline,
    },
    # Also include aggregate-style fields for compatibility with chart scripts
    'rps': peak_achieved,
    'successful_rps': peak_successful,
    'error_rate': steps[-1].get('error_rate', 0) if steps else 0,
    'latency': {
        'p95_ms': max_stable.get('p95_ms', 0) if max_stable else (steps[-1].get('p95_ms', 0) if steps else 0),
        'p99_ms': max_stable.get('p99_ms', 0) if max_stable else (steps[-1].get('p99_ms', 0) if steps else 0),
        'avg_ms': max_stable.get('avg_ms', 0) if max_stable else (steps[-1].get('avg_ms', 0) if steps else 0),
    },
    'headline': headline,
}

output_file = results_dir / f'stepwise_{target}.json'
with open(output_file, 'w') as f:
    json.dump(combined, f, indent=2)

print(f"  ✓ Combined: {output_file}")
print(f"  Headline: {headline}")
PYTHON_SCRIPT

done

# Generate summary table
echo ""
echo -e "${GREEN}========================================${NC}"
echo -e "${GREEN}  BENCHMARK COMPLETE${NC}"
echo -e "${GREEN}========================================${NC}"
echo ""
echo "Results saved to: $RESULTS_DIR"
echo ""

# Print summary table
python3 - "$RESULTS_DIR" << 'SUMMARY_SCRIPT'
import json
import sys
from pathlib import Path

results_dir = Path(sys.argv[1])
stepwise_files = list(results_dir.glob('stepwise_*.json'))

if not stepwise_files:
    print("No combined results found")
    sys.exit(0)

print("=" * 90)
print(f"{'Gateway':<20} {'Peak RPS':>10} {'Max Stable':>12} {'p95 (ms)':>10} {'Breaking @':>12} {'Status':>12}")
print("-" * 90)

for f in sorted(stepwise_files):
    with open(f) as fp:
        data = json.load(fp)

    name = data.get('target_name', data.get('target', 'Unknown'))
    peak = data.get('summary', {}).get('peak_successful_rps', 0)
    max_stable = data.get('summary', {}).get('max_stable_rps', 'N/A')
    p95 = data.get('summary', {}).get('p95_at_max_stable_ms', 0)
    breaking = data.get('summary', {}).get('breaking_point_rps', 'N/A')

    status = 'OK' if max_stable != 'N/A' else 'UNSTABLE'

    print(f"{name:<20} {peak:>10} {str(max_stable):>12} {p95:>10.2f} {str(breaking):>12} {status:>12}")

print("=" * 90)
print("\nHEADLINES:")
for f in sorted(stepwise_files):
    with open(f) as fp:
        data = json.load(fp)
    print(f"  • {data.get('headline', 'N/A')}")

SUMMARY_SCRIPT

echo ""
echo "To generate charts:"
echo "  python scripts/generate_blog_charts.py $RESULTS_DIR"
