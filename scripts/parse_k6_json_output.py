#!/usr/bin/env python3
"""
Parse k6 JSON output (from --out json) to extract per-scenario metrics.

k6's handleSummary only gets aggregate metrics, but --out json streams
every metric with tags, allowing us to extract true per-scenario data.

Usage:
    k6 run --out json=output.json -e TARGET=vidai k6/scenarios/stepwise_max_rps.js
    python scripts/parse_k6_json_output.py output.json

The JSON file contains newline-delimited JSON objects like:
{
  "type": "Point",
  "metric": "http_req_duration",
  "data": {
    "time": "2024-01-01T00:00:00Z",
    "value": 1.234,
    "tags": {
      "scenario": "step_1000",
      "target": "vidai"
    }
  }
}
"""

import json
import sys
from pathlib import Path
from collections import defaultdict
from datetime import datetime
import statistics


def parse_k6_json(json_path: Path) -> dict:
    """Parse k6 JSON output and extract per-scenario metrics."""

    # Storage for per-scenario metrics
    scenarios = defaultdict(lambda: {
        'latencies': [],
        'successes': 0,
        'failures': 0,
        'requests': 0,
    })

    target = None
    target_name = None

    with open(json_path, 'r') as f:
        for line in f:
            line = line.strip()
            if not line:
                continue

            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue

            if obj.get('type') != 'Point':
                continue

            metric = obj.get('metric', '')
            data = obj.get('data', {})
            tags = data.get('tags', {})
            value = data.get('value')

            # Extract target from tags
            if tags.get('target') and not target:
                target = tags['target']

            # Get scenario from tags
            scenario = tags.get('scenario', 'unknown')
            if scenario == 'unknown' or scenario == 'warmup':
                continue

            # Collect metrics by scenario
            if metric == 'http_req_duration':
                scenarios[scenario]['latencies'].append(value)
            elif metric == 'http_req_failed':
                if value:  # 1 = failed
                    scenarios[scenario]['failures'] += 1
                else:
                    scenarios[scenario]['successes'] += 1
            elif metric == 'http_reqs':
                scenarios[scenario]['requests'] += 1

    # Process scenarios into steps
    steps = []
    target_names = {
        'vidai': 'VidaiServer',
        'litellm': 'LiteLLM',
        'bifrost': 'Bifrost',
        'portkey': 'Portkey',
        'baseline': 'Baseline (VidaiMock)',
    }
    target_name = target_names.get(target, target) if target else 'Unknown'

    for scenario, data in sorted(scenarios.items(), key=lambda x: int(x[0].replace('step_', ''))):
        if not scenario.startswith('step_'):
            continue

        target_rps = int(scenario.replace('step_', ''))
        latencies = data['latencies']
        total_reqs = data['successes'] + data['failures']

        if not latencies or total_reqs == 0:
            continue

        # Calculate metrics
        latencies_sorted = sorted(latencies)
        p50_idx = int(len(latencies_sorted) * 0.50)
        p90_idx = int(len(latencies_sorted) * 0.90)
        p95_idx = int(len(latencies_sorted) * 0.95)
        p99_idx = min(int(len(latencies_sorted) * 0.99), len(latencies_sorted) - 1)

        error_rate = data['failures'] / total_reqs if total_reqs > 0 else 0

        # Assume 20s duration (default STEP_DURATION)
        duration = 20
        achieved_rps = total_reqs / duration
        successful_rps = data['successes'] / duration

        step = {
            'target_rps': target_rps,
            'achieved_rps': round(achieved_rps),
            'successful_rps': round(successful_rps),
            'error_rate': error_rate,
            'error_count': data['failures'],
            'total_requests': total_reqs,
            'p50_ms': latencies_sorted[p50_idx] if latencies_sorted else 0,
            'p90_ms': latencies_sorted[p90_idx] if latencies_sorted else 0,
            'p95_ms': latencies_sorted[p95_idx] if latencies_sorted else 0,
            'p99_ms': latencies_sorted[p99_idx] if latencies_sorted else 0,
            'avg_ms': statistics.mean(latencies) if latencies else 0,
            'max_ms': max(latencies) if latencies else 0,
            'min_ms': min(latencies) if latencies else 0,
            'stable': error_rate < 0.05,
            'latency_ok': latencies_sorted[p95_idx] < 50 if latencies_sorted else False,
            'latency_reliable': error_rate < 0.10,
            'estimated': False,
        }
        steps.append(step)

    if not steps:
        return None

    # Calculate summary
    stable_steps = [s for s in steps if s['stable']]
    max_stable = stable_steps[-1] if stable_steps else None
    breaking_step = next((s for s in steps if not s['stable']), None)
    peak_achieved = max(s['achieved_rps'] for s in steps)
    peak_successful = max(s['successful_rps'] for s in steps)

    # Generate headline
    if max_stable:
        headline = f"{target_name}: {peak_successful} RPS @ {max_stable['p95_ms']:.1f}ms p95"
    else:
        headline = f"{target_name}: UNSTABLE - All steps had >5% errors"

    return {
        'test_name': 'stepwise_max_rps',
        'target': target,
        'target_name': target_name,
        'timestamp': datetime.now().isoformat(),
        'parsed_from_json_output': True,
        'accurate_per_step': True,
        'config': {
            'rps_steps': [s['target_rps'] for s in steps],
            'step_duration_seconds': 20,
        },
        'steps': steps,
        'summary': {
            'max_stable_rps': max_stable['achieved_rps'] if max_stable else None,
            'p95_at_max_stable_ms': max_stable['p95_ms'] if max_stable else None,
            'p99_at_max_stable_ms': max_stable['p99_ms'] if max_stable else None,
            'breaking_point_rps': breaking_step['target_rps'] if breaking_step else None,
            'peak_achieved_rps': peak_achieved,
            'peak_successful_rps': peak_successful,
            'headline': headline,
        },
        # Aggregate fields for chart compatibility
        'rps': peak_achieved,
        'successful_rps': peak_successful,
        'error_rate': steps[-1]['error_rate'] if steps else 0,
        'latency': {
            'p95_ms': max_stable['p95_ms'] if max_stable else (steps[-1]['p95_ms'] if steps else 0),
            'p99_ms': max_stable['p99_ms'] if max_stable else (steps[-1]['p99_ms'] if steps else 0),
            'avg_ms': max_stable['avg_ms'] if max_stable else (steps[-1]['avg_ms'] if steps else 0),
        },
        'headline': headline,
    }


def print_table(results: dict):
    """Print a formatted table of results."""
    steps = results.get('steps', [])
    if not steps:
        print("No steps found")
        return

    print(f"\n{'=' * 100}")
    print(f"  STEPWISE MAX RPS RESULTS - {results.get('target_name', 'Unknown')}")
    print(f"{'=' * 100}")
    print()
    print(f"  {'Step':>4} | {'Target':>6} | {'Achieved':>8} | {'Success':>7} | {'Errors':>7} | {'p95':>9} | {'p99':>9} | Status")
    print(f"  {'-'*4}-+-{'-'*6}-+-{'-'*8}-+-{'-'*7}-+-{'-'*7}-+-{'-'*9}-+-{'-'*9}-+--------")

    for i, step in enumerate(steps, 1):
        # Use ASCII-safe status indicators for cross-platform compatibility
        status = 'STABLE' if step['stable'] else ('DEGRADED' if step['error_rate'] < 0.20 else 'FAILING')
        error_pct = step['error_rate'] * 100
        p95_str = f"{step['p95_ms']:.2f}ms"
        p99_str = f"{step['p99_ms']:.2f}ms"

        print(f"  {i:>4} | {step['target_rps']:>6} | {step['achieved_rps']:>8} | {step['successful_rps']:>7} | {error_pct:>6.1f}% | {p95_str:>9} | {p99_str:>9} | {status}")

    print()
    print(f"{'=' * 100}")
    print(f"  SUMMARY")
    print(f"{'=' * 100}")

    summary = results.get('summary', {})
    if summary.get('max_stable_rps'):
        print(f"  Max Stable RPS:     {summary['max_stable_rps']} (at p95 = {summary['p95_at_max_stable_ms']:.2f}ms)")
    else:
        print(f"  Max Stable RPS:     NONE - All steps had >5% errors")

    if summary.get('breaking_point_rps'):
        print(f"  Breaking Point:     {summary['breaking_point_rps']} RPS")

    print(f"  Peak Achieved RPS:  {summary.get('peak_achieved_rps', 0)}")
    print(f"  Peak Successful:    {summary.get('peak_successful_rps', 0)}")
    print()
    print(f"  HEADLINE: {summary.get('headline', 'N/A')}")
    print(f"{'=' * 100}")


def main():
    if len(sys.argv) < 2:
        print("Usage: python parse_k6_json_output.py <k6_output.json> [output_dir]")
        print("")
        print("Example:")
        print("  k6 run --out json=output.json -e TARGET=vidai k6/scenarios/stepwise_max_rps.js")
        print("  python scripts/parse_k6_json_output.py output.json results/")
        sys.exit(1)

    json_path = Path(sys.argv[1])
    output_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else json_path.parent

    if not json_path.exists():
        print(f"Error: File not found: {json_path}")
        sys.exit(1)

    print(f"Parsing: {json_path}")
    results = parse_k6_json(json_path)

    if not results:
        print("Error: Could not extract any scenario data from the file")
        sys.exit(1)

    # Print table
    print_table(results)

    # Save results
    output_dir.mkdir(parents=True, exist_ok=True)
    output_file = output_dir / f"stepwise_{results['target']}.json"
    with open(output_file, 'w') as f:
        json.dump(results, f, indent=2)
    print(f"\nSaved: {output_file}")


if __name__ == '__main__':
    main()
