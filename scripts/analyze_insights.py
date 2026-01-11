#!/usr/bin/env python3
"""
Benchmark Insights Generator

Generates clear, actionable charts from benchmark results.
Each chart answers a specific question with readable axes and legends.

Usage:
    python scripts/analyze_insights.py results/TIMESTAMP/
    python scripts/analyze_insights.py results/TIMESTAMP/ --sample-rate 10
"""

import json
import sys
from pathlib import Path
from collections import defaultdict
from datetime import datetime
import gzip
import argparse

try:
    import matplotlib.pyplot as plt
    import matplotlib.patches as mpatches
    HAS_MATPLOTLIB = True
except ImportError:
    HAS_MATPLOTLIB = False
    print("ERROR: matplotlib required. Install with: pip install matplotlib")
    sys.exit(1)

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    HAS_NUMPY = False
    print("ERROR: numpy required. Install with: pip install numpy")
    sys.exit(1)


# ============================================
# GATEWAY CONFIGURATION
# ============================================
GATEWAY_COLORS = {
    'baseline': '#2ecc71',
    'vidai_layer1': '#3498db',
    'vidai_layer2': '#9b59b6',
    'vidai_layer3': '#e74c3c',
    'bifrost': '#f39c12',
    'litellm': '#1abc9c',
    'portkey': '#e91e63',
}

GATEWAY_ORDER = ['baseline', 'vidai_layer1', 'vidai_layer2', 'vidai_layer3', 'bifrost', 'litellm', 'portkey']

GATEWAY_LABELS = {
    'baseline': 'Baseline',
    'vidai_layer1': 'Vidai L1',
    'vidai_layer2': 'Vidai L2',
    'vidai_layer3': 'Vidai L3',
    'bifrost': 'Bifrost',
    'litellm': 'LiteLLM',
    'portkey': 'Portkey',
}


def get_gateway_id(filename: str) -> str:
    """Extract gateway ID from filename."""
    name = filename.lower()
    for gw in GATEWAY_ORDER:
        if gw in name:
            return gw
    return 'unknown'


def get_color(gw: str) -> str:
    return GATEWAY_COLORS.get(gw, '#95a5a6')


def get_label(gw: str) -> str:
    return GATEWAY_LABELS.get(gw, gw)


# ============================================
# DATA LOADING - Only load what's needed
# ============================================
def load_summary_json(filepath: Path) -> dict:
    """Load a summary JSON file."""
    try:
        with open(filepath, 'r') as f:
            return json.load(f)
    except Exception as e:
        print(f"  Error loading {filepath.name}: {e}")
        return None


def load_raw_json_latencies(filepath: Path, sample_rate: int = 1) -> list:
    """Stream-parse raw JSON, return latencies only."""
    latencies = []
    count = 0

    opener = gzip.open if filepath.suffix == '.gz' else open

    try:
        with opener(filepath, 'rt') as f:
            for line in f:
                if 'http_req_duration' not in line:
                    continue
                try:
                    point = json.loads(line.strip())
                    if point.get('type') == 'Point' and point.get('metric') == 'http_req_duration':
                        count += 1
                        if sample_rate > 1 and count % sample_rate != 0:
                            continue
                        value = point.get('data', {}).get('value')
                        if value is not None:
                            latencies.append(float(value))
                except json.JSONDecodeError:
                    continue
    except Exception as e:
        print(f"  Error reading {filepath.name}: {e}")

    return latencies


def load_raw_json_with_timestamps(filepath: Path, sample_rate: int = 1) -> tuple:
    """Stream-parse raw JSON, return (latencies, timestamps)."""
    latencies = []
    timestamps = []
    count = 0

    opener = gzip.open if filepath.suffix == '.gz' else open

    try:
        with opener(filepath, 'rt') as f:
            for line in f:
                if 'http_req_duration' not in line:
                    continue
                try:
                    point = json.loads(line.strip())
                    if point.get('type') == 'Point' and point.get('metric') == 'http_req_duration':
                        count += 1
                        if sample_rate > 1 and count % sample_rate != 0:
                            continue
                        data = point.get('data', {})
                        value = data.get('value')
                        time_str = data.get('time')
                        if value is not None:
                            latencies.append(float(value))
                            if time_str:
                                try:
                                    ts = datetime.fromisoformat(time_str.replace('Z', '+00:00'))
                                    timestamps.append(ts.timestamp())
                                except:
                                    timestamps.append(None)
                            else:
                                timestamps.append(None)
                except json.JSONDecodeError:
                    continue
    except Exception as e:
        print(f"  Error reading {filepath.name}: {e}")

    return latencies, timestamps


def find_files(results_dir: Path, pattern: str) -> dict:
    """Find files matching pattern, grouped by gateway (excludes _raw files)."""
    files = {}
    for f in results_dir.glob(pattern):
        # Skip raw files - we want summary files only
        if '_raw' in f.name:
            continue
        gw = get_gateway_id(f.name)
        if gw != 'unknown':
            files[gw] = f
    return files


def find_files_with_variant(results_dir: Path, pattern: str) -> dict:
    """Find files with variants (e.g., bursty_spike_*, bursty_wave_*). Excludes _raw files."""
    files = defaultdict(dict)
    for f in results_dir.glob(pattern):
        # Skip raw files - we want summary files only
        if '_raw' in f.name:
            continue
        gw = get_gateway_id(f.name)
        if gw != 'unknown':
            # Extract variant from filename
            name = f.name
            parts = name.replace('.json', '').split('_')
            if len(parts) >= 2:
                variant = parts[1]  # e.g., 'spike', 'wave', 'fast', 'medium'
                files[variant][gw] = f
    return dict(files)


# ============================================
# CHART HELPERS
# ============================================
def setup_chart(figsize=(12, 7)):
    """Create figure with good defaults."""
    fig, ax = plt.subplots(figsize=figsize)
    ax.spines['top'].set_visible(False)
    ax.spines['right'].set_visible(False)
    return fig, ax


def add_insight_box(ax, text: str, position='top'):
    """Add insight text box to chart."""
    if position == 'top':
        ax.text(0.5, 1.02, text, transform=ax.transAxes, ha='center', va='bottom',
                fontsize=10, style='italic', color='#555555')
    else:
        ax.text(0.02, 0.98, text, transform=ax.transAxes, ha='left', va='top',
                fontsize=10, style='italic', color='#555555',
                bbox=dict(boxstyle='round', facecolor='#f0f0f0', alpha=0.8))


def add_good_bad_legend(ax, good_text: str, bad_text: str):
    """Add legend explaining what's good vs bad."""
    good_patch = mpatches.Patch(color='#2ecc71', label=f'✓ Good: {good_text}')
    bad_patch = mpatches.Patch(color='#e74c3c', label=f'✗ Bad: {bad_text}')
    ax.legend(handles=[good_patch, bad_patch], loc='upper right', fontsize=9)


def save_chart(fig, output_dir: Path, name: str):
    """Save chart with tight layout."""
    plt.tight_layout()
    filepath = output_dir / f'{name}.png'
    plt.savefig(filepath, dpi=150, bbox_inches='tight')
    plt.close()
    print(f"  Created: {name}.png")


# ============================================
# STEPWISE CHARTS
# ============================================
def chart_stepwise_latency_vs_rps(results_dir: Path, output_dir: Path):
    """
    Chart 1: Line chart of p95 latency vs RPS
    INSIGHT: At what RPS does each gateway start to struggle?
    """
    print("\n[1] Stepwise: Latency vs RPS curve...")

    files = find_files(results_dir, 'throughput_stepwise_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        print("  No stepwise summary files found")
        return

    fig, ax = setup_chart(figsize=(14, 8))

    max_rps_values = {}

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data or 'steps' not in data:
            continue

        steps = data['steps']
        rps_values = [s['target_rps'] for s in steps]
        p95_values = [s['p95_ms'] for s in steps]

        ax.plot(rps_values, p95_values, 'o-', color=get_color(gw),
                label=get_label(gw), linewidth=2.5, markersize=8)

        # Find max stable RPS
        for s in reversed(steps):
            if s.get('stable', False) or s.get('error_rate', 1) < 0.05:
                max_rps_values[gw] = s['target_rps']
                break

    ax.set_xlabel('Target RPS', fontsize=12, fontweight='bold')
    ax.set_ylabel('p95 Latency (ms)', fontsize=12, fontweight='bold')
    ax.set_title('How Does Latency Scale With Load?', fontsize=14, fontweight='bold', pad=20)

    # Add 50ms threshold line
    ax.axhline(y=50, color='#e74c3c', linestyle='--', alpha=0.7, linewidth=1.5)
    ax.text(ax.get_xlim()[1], 52, '50ms threshold', ha='right', va='bottom',
            color='#e74c3c', fontsize=9)

    ax.set_yscale('log')
    ax.set_ylim(bottom=0.1)
    ax.legend(loc='upper left', fontsize=10, framealpha=0.9)
    ax.grid(True, alpha=0.3, which='both')

    # Insight text
    if max_rps_values:
        best_gw = max(max_rps_values.items(), key=lambda x: x[1])
        insight = f"Insight: {get_label(best_gw[0])} handles highest load ({best_gw[1]:,} RPS stable)"
        add_insight_box(ax, insight, position='top')

    save_chart(fig, output_dir, 'stepwise_latency_vs_rps')


def chart_stepwise_overhead(results_dir: Path, output_dir: Path):
    """
    Chart 2: Bar chart of overhead vs baseline
    INSIGHT: How much latency does each gateway add?
    """
    print("\n[2] Stepwise: Gateway overhead...")

    files = find_files(results_dir, 'throughput_stepwise_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files or 'baseline' not in files:
        print("  No baseline found for overhead comparison")
        return

    # Get baseline p95 at a reference RPS (e.g., 5000)
    baseline_data = load_summary_json(files['baseline'])
    if not baseline_data:
        return

    baseline_p95 = None
    ref_rps = 5000
    for s in baseline_data.get('steps', []):
        if s['target_rps'] == ref_rps:
            baseline_p95 = s['p95_ms']
            break

    if baseline_p95 is None:
        # Use last stable step
        for s in reversed(baseline_data.get('steps', [])):
            if s.get('stable', False):
                baseline_p95 = s['p95_ms']
                ref_rps = s['target_rps']
                break

    if baseline_p95 is None:
        print("  Could not determine baseline p95")
        return

    gateways = []
    overheads = []
    colors = []

    for gw in GATEWAY_ORDER:
        if gw == 'baseline' or gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        gw_p95 = None
        for s in data.get('steps', []):
            if s['target_rps'] == ref_rps:
                gw_p95 = s['p95_ms']
                break

        if gw_p95 is None:
            continue

        overhead = gw_p95 - baseline_p95
        gateways.append(get_label(gw))
        overheads.append(overhead)
        colors.append(get_color(gw))

    if not gateways:
        return

    fig, ax = setup_chart(figsize=(10, 6))

    y_pos = range(len(gateways))
    bars = ax.barh(y_pos, overheads, color=colors, height=0.6)

    ax.set_yticks(y_pos)
    ax.set_yticklabels(gateways, fontsize=11)
    ax.set_xlabel('Overhead (ms) = Gateway p95 - Baseline p95', fontsize=12, fontweight='bold')
    ax.set_title(f'Gateway Overhead at {ref_rps:,} RPS\n(Baseline p95 = {baseline_p95:.1f}ms)',
                 fontsize=14, fontweight='bold', pad=20)

    ax.axvline(x=0, color='black', linewidth=0.5)

    # Add value labels
    for bar, overhead in zip(bars, overheads):
        x_pos = bar.get_width() + 0.3 if overhead >= 0 else bar.get_width() - 0.3
        ha = 'left' if overhead >= 0 else 'right'
        color = '#2ecc71' if overhead < 5 else '#f39c12' if overhead < 20 else '#e74c3c'
        ax.text(x_pos, bar.get_y() + bar.get_height()/2, f'{overhead:+.1f}ms',
                va='center', ha=ha, fontsize=11, fontweight='bold', color=color)

    ax.grid(True, alpha=0.3, axis='x')

    # Good/bad reference
    ax.axvline(x=5, color='#2ecc71', linestyle=':', alpha=0.5)
    ax.axvline(x=20, color='#e74c3c', linestyle=':', alpha=0.5)
    ax.text(5, ax.get_ylim()[1], ' <5ms: Excellent', va='bottom', ha='left', fontsize=9, color='#2ecc71')
    ax.text(20, ax.get_ylim()[1], ' >20ms: Poor', va='bottom', ha='left', fontsize=9, color='#e74c3c')

    save_chart(fig, output_dir, 'stepwise_overhead')


def chart_stepwise_max_rps_table(results_dir: Path, output_dir: Path):
    """
    Chart 3: Table showing max stable RPS per gateway
    INSIGHT: What's the maximum RPS each gateway can handle?
    """
    print("\n[3] Stepwise: Max stable RPS table...")

    files = find_files(results_dir, 'throughput_stepwise_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        return

    fig, ax = plt.subplots(figsize=(10, 4))
    ax.axis('off')

    table_data = []
    cell_colors = []

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        summary = data.get('summary', {})
        max_rps = summary.get('max_stable_rps', 'N/A')
        p95 = summary.get('p95_at_max_stable_ms', 'N/A')

        if isinstance(max_rps, (int, float)):
            max_rps_str = f'{int(max_rps):,}'
            if max_rps >= 8000:
                color = '#d5f4e6'  # Light green
            elif max_rps >= 4000:
                color = '#fef9e7'  # Light yellow
            else:
                color = '#fadbd8'  # Light red
        else:
            max_rps_str = str(max_rps)
            color = '#f5f5f5'

        if isinstance(p95, (int, float)):
            p95_str = f'{p95:.1f}ms'
        else:
            p95_str = str(p95)

        table_data.append([get_label(gw), max_rps_str, p95_str])
        cell_colors.append([get_color(gw) + '33', color, '#ffffff'])

    if not table_data:
        plt.close()
        return

    table = ax.table(
        cellText=table_data,
        colLabels=['Gateway', 'Max Stable RPS', 'p95 at Max'],
        cellColours=cell_colors,
        colColours=['#d5dbdb', '#d5dbdb', '#d5dbdb'],
        loc='center',
        cellLoc='center',
    )
    table.auto_set_font_size(False)
    table.set_fontsize(12)
    table.scale(1.2, 2)

    ax.set_title('Maximum Stable RPS Per Gateway\n(Stable = <5% errors, achieved ≥95% target)',
                 fontsize=14, fontweight='bold', pad=20)

    save_chart(fig, output_dir, 'stepwise_max_rps_table')


# ============================================
# BURSTY CHARTS
# ============================================
def chart_bursty_timeseries(results_dir: Path, output_dir: Path, sample_rate: int = 10):
    """
    Chart 4-6: Time-series of latency during burst patterns
    INSIGHT: How does latency behave during traffic spikes?
    """
    print("\n[4-6] Bursty: Time-series per pattern...")

    patterns = ['spike', 'wave', 'staircase']

    for pattern in patterns:
        files = find_files(results_dir, f'bursty_{pattern}_*_raw.json')

        if not files:
            print(f"  No raw files for pattern: {pattern}")
            continue

        fig, ax = setup_chart(figsize=(14, 7))

        for gw in GATEWAY_ORDER:
            if gw not in files:
                continue

            print(f"  Loading {pattern}/{gw}...")
            latencies, timestamps = load_raw_json_with_timestamps(files[gw], sample_rate=sample_rate)

            if not latencies or not timestamps or None in timestamps:
                continue

            # Convert to relative time
            min_ts = min(t for t in timestamps if t)
            times = [(t - min_ts) for t in timestamps if t]

            # Compute rolling p95 (window of 100 points after sampling)
            window = 100
            if len(latencies) < window:
                continue

            roll_times = []
            roll_p95 = []
            for i in range(0, len(latencies) - window, window // 2):
                w = latencies[i:i + window]
                roll_times.append(times[i + window // 2])
                roll_p95.append(np.percentile(w, 95))

            ax.plot(roll_times, roll_p95, color=get_color(gw), label=get_label(gw),
                    linewidth=2, alpha=0.8)

        ax.set_xlabel('Time (seconds)', fontsize=12, fontweight='bold')
        ax.set_ylabel('Rolling p95 Latency (ms) [log scale]', fontsize=12, fontweight='bold')
        ax.set_title(f'Latency During "{pattern.title()}" Traffic Pattern\n'
                     f'How does each gateway handle traffic changes?',
                     fontsize=14, fontweight='bold', pad=20)
        ax.set_yscale('log')
        ax.set_ylim(bottom=0.1)
        ax.legend(loc='upper right', fontsize=10)
        ax.grid(True, alpha=0.3, which='both')

        # Add pattern description
        descriptions = {
            'spike': 'Pattern: 500 → 5000 → 500 RPS (sudden surge)',
            'wave': 'Pattern: Sine wave 1000-4000 RPS (gradual)',
            'staircase': 'Pattern: 1000 → 2000 → 3000 → 4000 RPS (steps)',
        }
        add_insight_box(ax, descriptions.get(pattern, ''), position='top')

        save_chart(fig, output_dir, f'bursty_{pattern}_timeseries')


def chart_bursty_comparison(results_dir: Path, output_dir: Path):
    """
    Chart 7: Compare latency across patterns (grouped by gateway)
    INSIGHT: Which gateway handles bursts best? Flat bars = pattern independent.
    """
    print("\n[7] Bursty: Pattern comparison...")

    patterns = ['spike', 'wave', 'staircase']
    pattern_labels = {'spike': 'Spike (500→5000)', 'wave': 'Wave (1k-4k)', 'staircase': 'Staircase (steps)'}
    pattern_colors = {'spike': '#e74c3c', 'wave': '#3498db', 'staircase': '#2ecc71'}

    # Collect p95 for each pattern/gateway
    data = defaultdict(dict)

    for pattern in patterns:
        files = find_files(results_dir, f'bursty_{pattern}_*.json')
        files = {k: v for k, v in files.items() if '_raw' not in str(v)}

        for gw, filepath in files.items():
            summary = load_summary_json(filepath)
            if summary:
                p95 = summary.get('results', {}).get('latency', {}).get('p95_ms', 0)
                data[gw][pattern] = p95

    if not data:
        print("  No bursty summary data found")
        return

    fig, ax = setup_chart(figsize=(14, 7))

    # Group by gateway (x-axis = gateways, bars = patterns)
    gateways_present = [gw for gw in GATEWAY_ORDER if gw in data]
    x = np.arange(len(gateways_present))
    width = 0.25
    n_patterns = len(patterns)
    offsets = np.linspace(-(n_patterns-1)*width/2, (n_patterns-1)*width/2, n_patterns)

    for i, pattern in enumerate(patterns):
        values = [data[gw].get(pattern, 0) for gw in gateways_present]
        ax.bar(x + offsets[i], values, width, label=pattern_labels[pattern], color=pattern_colors[pattern])

    ax.set_xticks(x)
    ax.set_xticklabels([get_label(gw) for gw in gateways_present], fontsize=11)
    ax.set_ylabel('p95 Latency (ms) [log scale]', fontsize=12, fontweight='bold')
    ax.set_title('Latency by Burst Pattern (per Gateway)\nFlat bars = handles all patterns well. Spike bar higher = struggles with sudden bursts.',
                 fontsize=14, fontweight='bold', pad=20)
    ax.set_yscale('log')
    ax.set_ylim(bottom=0.1)
    ax.legend(loc='upper right', fontsize=10, title='Traffic Pattern')
    ax.grid(True, alpha=0.3, axis='y', which='both')

    save_chart(fig, output_dir, 'bursty_pattern_comparison')


# ============================================
# CHAOS CHARTS
# ============================================
def chart_chaos_error_amplification(results_dir: Path, output_dir: Path):
    """
    Chart 8: Error amplification ratio
    INSIGHT: Does gateway make errors worse or pass through cleanly?
    """
    print("\n[8] Chaos: Error amplification...")

    files = find_files(results_dir, 'chaos_resilience_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        print("  No chaos summary files found")
        return

    gateways = []
    ratios = []
    colors = []

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        ratio = data.get('analysis', {}).get('error_amplification', 1.0)
        gateways.append(get_label(gw))
        ratios.append(ratio)

        if ratio <= 1.05:
            colors.append('#2ecc71')  # Green - clean pass-through
        elif ratio <= 1.5:
            colors.append('#f39c12')  # Orange - some amplification
        else:
            colors.append('#e74c3c')  # Red - significant amplification

    if not gateways:
        return

    fig, ax = setup_chart(figsize=(10, 6))

    y_pos = range(len(gateways))
    bars = ax.barh(y_pos, ratios, color=colors, height=0.6)

    ax.set_yticks(y_pos)
    ax.set_yticklabels(gateways, fontsize=11)
    ax.set_xlabel('Error Amplification Ratio', fontsize=12, fontweight='bold')
    ax.set_title('Does Gateway Add Errors?\n(1.0 = clean pass-through, >1.0 = gateway adds errors)',
                 fontsize=14, fontweight='bold', pad=20)

    # Reference line at 1.0
    ax.axvline(x=1.0, color='#2ecc71', linewidth=2, linestyle='-', label='Perfect (1.0x)')
    ax.axvline(x=1.5, color='#e74c3c', linewidth=1.5, linestyle='--', label='Warning (1.5x)')

    # Value labels
    for bar, ratio in zip(bars, ratios):
        ax.text(bar.get_width() + 0.02, bar.get_y() + bar.get_height()/2,
                f'{ratio:.2f}x', va='center', fontsize=11, fontweight='bold')

    ax.legend(loc='lower right', fontsize=10)
    ax.grid(True, alpha=0.3, axis='x')
    ax.set_xlim(left=0)

    save_chart(fig, output_dir, 'chaos_error_amplification')


def chart_chaos_latency(results_dir: Path, output_dir: Path):
    """
    Chart 9: Latency during chaos
    INSIGHT: Does error handling slow down the gateway?
    """
    print("\n[9] Chaos: Latency during errors...")

    files = find_files(results_dir, 'chaos_resilience_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        return

    gateways = []
    p95_values = []
    colors = []

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        p95 = data.get('latency', {}).get('p95_ms', 0)
        gateways.append(get_label(gw))
        p95_values.append(p95)
        colors.append(get_color(gw))

    if not gateways:
        return

    fig, ax = setup_chart(figsize=(10, 6))

    y_pos = range(len(gateways))
    bars = ax.barh(y_pos, p95_values, color=colors, height=0.6)

    ax.set_yticks(y_pos)
    ax.set_yticklabels(gateways, fontsize=11)
    ax.set_xlabel('p95 Latency During Chaos (ms) [log scale]', fontsize=12, fontweight='bold')
    ax.set_title('Latency While Handling Errors\nDoes error handling add latency?',
                 fontsize=14, fontweight='bold', pad=20)

    ax.set_xscale('log')
    ax.set_xlim(left=0.1)

    for bar, val in zip(bars, p95_values):
        ax.text(bar.get_width() * 1.1, bar.get_y() + bar.get_height()/2,
                f'{val:.1f}ms', va='center', fontsize=11)

    ax.grid(True, alpha=0.3, axis='x', which='both')

    save_chart(fig, output_dir, 'chaos_latency')


# ============================================
# TOOLS CHARTS
# ============================================
def chart_tools_success_rate(results_dir: Path, output_dir: Path):
    """
    Chart 10: Tool calling success rate
    INSIGHT: Does gateway correctly handle function calling?
    """
    print("\n[10] Tools: Success rate...")

    files = find_files(results_dir, 'tools_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        print("  No tools summary files found")
        return

    gateways = []
    rates = []
    colors = []

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        rate = data.get('results', {}).get('tool_call_rate', 0) * 100
        gateways.append(get_label(gw))
        rates.append(rate)

        if rate >= 99:
            colors.append('#2ecc71')
        elif rate >= 95:
            colors.append('#f39c12')
        else:
            colors.append('#e74c3c')

    if not gateways:
        return

    fig, ax = setup_chart(figsize=(10, 6))

    y_pos = range(len(gateways))
    bars = ax.barh(y_pos, rates, color=colors, height=0.6)

    ax.set_yticks(y_pos)
    ax.set_yticklabels(gateways, fontsize=11)
    ax.set_xlabel('Tool Call Success Rate (%)', fontsize=12, fontweight='bold')
    ax.set_title('Function/Tool Calling Support\nDoes gateway correctly return tool_calls?',
                 fontsize=14, fontweight='bold', pad=20)

    ax.axvline(x=99, color='#2ecc71', linestyle='--', alpha=0.7, label='Excellent (≥99%)')
    ax.axvline(x=95, color='#f39c12', linestyle='--', alpha=0.7, label='Acceptable (≥95%)')

    for bar, rate in zip(bars, rates):
        ax.text(bar.get_width() + 0.5, bar.get_y() + bar.get_height()/2,
                f'{rate:.1f}%', va='center', fontsize=11, fontweight='bold')

    ax.set_xlim(0, 105)
    ax.legend(loc='lower right', fontsize=10)
    ax.grid(True, alpha=0.3, axis='x')

    save_chart(fig, output_dir, 'tools_success_rate')


# ============================================
# PAYLOADS CHARTS
# ============================================
def chart_payloads_by_size(results_dir: Path, output_dir: Path):
    """
    Chart 11: Latency by response size (grouped by gateway)
    INSIGHT: How does response size affect latency? Flat bars = size independent.
    """
    print("\n[11] Payloads: Latency by size...")

    files = find_files(results_dir, 'payload_size_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        print("  No payload summary files found")
        return

    sizes = ['small', 'medium', 'large']
    size_labels = {'small': 'Small (~500B)', 'medium': 'Medium (~8KB)', 'large': 'Large (~32KB)'}
    size_colors = {'small': '#3498db', 'medium': '#9b59b6', 'large': '#e74c3c'}
    data = defaultdict(dict)

    for gw, filepath in files.items():
        summary = load_summary_json(filepath)
        if summary and 'results' in summary:
            results = summary['results']
            for size in sizes:
                if size in results:
                    data[gw][size] = results[size].get('p95', 0)

    if not data:
        return

    fig, ax = setup_chart(figsize=(14, 7))

    # Group by gateway (x-axis = gateways, bars = sizes)
    gateways_present = [gw for gw in GATEWAY_ORDER if gw in data]
    x = np.arange(len(gateways_present))
    width = 0.25
    n_sizes = len(sizes)
    offsets = np.linspace(-(n_sizes-1)*width/2, (n_sizes-1)*width/2, n_sizes)

    for i, size in enumerate(sizes):
        values = [data[gw].get(size, 0) for gw in gateways_present]
        ax.bar(x + offsets[i], values, width, label=size_labels[size], color=size_colors[size])

    ax.set_xticks(x)
    ax.set_xticklabels([get_label(gw) for gw in gateways_present], fontsize=11)
    ax.set_ylabel('p95 Latency (ms) [log scale]', fontsize=12, fontweight='bold')
    ax.set_title('Latency by Response Size (per Gateway)\nFlat bars = size independent (good). Rising bars = serialization overhead.',
                 fontsize=14, fontweight='bold', pad=20)
    ax.set_yscale('log')
    ax.set_ylim(bottom=0.1)
    ax.legend(loc='upper right', fontsize=10, title='Response Size')
    ax.grid(True, alpha=0.3, axis='y', which='both')

    save_chart(fig, output_dir, 'payloads_by_size')


# ============================================
# REALISTIC LATENCY CHARTS
# ============================================
def chart_latency_overhead_by_profile(results_dir: Path, output_dir: Path):
    """
    Chart 12: Overhead at different backend latencies (grouped by gateway)
    INSIGHT: Is gateway overhead consistent regardless of backend speed?
    """
    print("\n[12] Realistic Latency: Overhead by profile...")

    profiles = ['fast', 'medium', 'slow']
    profile_labels = {'fast': 'Fast (50ms)', 'medium': 'Medium (200ms)', 'slow': 'Slow (500ms)'}
    profile_colors = {'fast': '#2ecc71', 'medium': '#f39c12', 'slow': '#e74c3c'}

    data = defaultdict(dict)

    for profile in profiles:
        files = find_files(results_dir, f'latency_{profile}_*.json')
        files = {k: v for k, v in files.items() if '_raw' not in str(v)}

        for gw, filepath in files.items():
            summary = load_summary_json(filepath)
            if summary:
                overhead = summary.get('results', {}).get('overhead', {}).get('p95_ms', 0)
                data[gw][profile] = overhead

    if not data:
        print("  No latency profile data found")
        return

    fig, ax = setup_chart(figsize=(14, 7))

    # Group by gateway (x-axis = gateways, bars = profiles)
    gateways_present = [gw for gw in GATEWAY_ORDER if gw in data]
    x = np.arange(len(gateways_present))
    width = 0.25
    n_profiles = len(profiles)
    offsets = np.linspace(-(n_profiles-1)*width/2, (n_profiles-1)*width/2, n_profiles)

    for i, profile in enumerate(profiles):
        values = [data[gw].get(profile, 0) for gw in gateways_present]
        ax.bar(x + offsets[i], values, width, label=profile_labels[profile], color=profile_colors[profile])

    ax.set_xticks(x)
    ax.set_xticklabels([get_label(gw) for gw in gateways_present], fontsize=11)
    ax.set_ylabel('Gateway Overhead (ms) [log scale]', fontsize=12, fontweight='bold')
    ax.set_title('Gateway Overhead at Different Backend Latencies (per Gateway)\n'
                 'Flat bars = consistent overhead. Rising = connection pooling issues.',
                 fontsize=14, fontweight='bold', pad=20)
    ax.set_yscale('log')
    ax.set_ylim(bottom=0.1)
    ax.legend(loc='upper right', fontsize=10, title='Backend Latency')
    ax.grid(True, alpha=0.3, axis='y', which='both')

    save_chart(fig, output_dir, 'latency_overhead_by_profile')


# ============================================
# STREAMING CHARTS
# ============================================
def chart_streaming_validity(results_dir: Path, output_dir: Path):
    """
    Chart 13: Stream validity rate
    INSIGHT: Does gateway correctly pass through SSE streams?
    """
    print("\n[13] Streaming: Validity rate...")

    files = find_files(results_dir, 'streaming_*.json')
    files = {k: v for k, v in files.items() if '_raw' not in str(v)}

    if not files:
        print("  No streaming summary files found")
        return

    gateways = []
    rates = []
    colors = []

    for gw in GATEWAY_ORDER:
        if gw not in files:
            continue

        data = load_summary_json(files[gw])
        if not data:
            continue

        rate = data.get('results', {}).get('valid_rate', 0) * 100
        gateways.append(get_label(gw))
        rates.append(rate)

        if rate >= 99:
            colors.append('#2ecc71')
        elif rate >= 95:
            colors.append('#f39c12')
        else:
            colors.append('#e74c3c')

    if not gateways:
        return

    fig, ax = setup_chart(figsize=(10, 6))

    y_pos = range(len(gateways))
    bars = ax.barh(y_pos, rates, color=colors, height=0.6)

    ax.set_yticks(y_pos)
    ax.set_yticklabels(gateways, fontsize=11)
    ax.set_xlabel('Valid Stream Rate (%)', fontsize=12, fontweight='bold')
    ax.set_title('SSE Streaming Support\nDoes gateway correctly pass through streams?',
                 fontsize=14, fontweight='bold', pad=20)

    for bar, rate in zip(bars, rates):
        ax.text(bar.get_width() + 0.5, bar.get_y() + bar.get_height()/2,
                f'{rate:.1f}%', va='center', fontsize=11, fontweight='bold')

    ax.set_xlim(0, 105)
    ax.grid(True, alpha=0.3, axis='x')

    save_chart(fig, output_dir, 'streaming_validity')


# ============================================
# SUMMARY CHARTS
# ============================================
def chart_grade_matrix(results_dir: Path, output_dir: Path):
    """
    Chart 14: Grade heatmap across all scenarios
    INSIGHT: At a glance, which gateway is best overall?
    """
    print("\n[14] Summary: Grade matrix...")

    # Collect grades from all scenarios
    scenarios = {
        'Throughput': 'throughput_stepwise_*.json',
        'Chaos': 'chaos_resilience_*.json',
        'Tools': 'tools_*.json',
        'Streaming': 'streaming_*.json',
        'Bursty (Spike)': 'bursty_spike_*.json',
    }

    grade_map = {'A': 4, 'B': 3, 'C': 2, 'D': 1, 'F': 0}
    grade_colors = {'A': '#2ecc71', 'B': '#82e0aa', 'C': '#f9e79f', 'D': '#f5b041', 'F': '#e74c3c'}

    data = defaultdict(dict)

    for scenario_name, pattern in scenarios.items():
        files = find_files(results_dir, pattern)
        files = {k: v for k, v in files.items() if '_raw' not in str(v)}

        for gw, filepath in files.items():
            summary = load_summary_json(filepath)
            if summary:
                grade = summary.get('analysis', {}).get('grade', 'N/A')
                data[gw][scenario_name] = grade

    if not data:
        print("  No graded scenarios found")
        return

    # Build matrix
    gateways = [gw for gw in GATEWAY_ORDER if gw in data]
    scenario_names = list(scenarios.keys())

    fig, ax = plt.subplots(figsize=(12, 6))
    ax.axis('off')

    table_data = []
    cell_colors = []

    for gw in gateways:
        row = [get_label(gw)]
        row_colors = [get_color(gw) + '33']

        for scenario in scenario_names:
            grade = data[gw].get(scenario, 'N/A')
            row.append(grade)
            row_colors.append(grade_colors.get(grade, '#f5f5f5'))

        table_data.append(row)
        cell_colors.append(row_colors)

    if not table_data:
        plt.close()
        return

    col_labels = ['Gateway'] + scenario_names

    table = ax.table(
        cellText=table_data,
        colLabels=col_labels,
        cellColours=cell_colors,
        colColours=['#d5dbdb'] * len(col_labels),
        loc='center',
        cellLoc='center',
    )
    table.auto_set_font_size(False)
    table.set_fontsize(11)
    table.scale(1.2, 2)

    ax.set_title('Overall Performance Grade Matrix\n'
                 'A=Excellent  B=Good  C=Fair  D=Poor  F=Failing',
                 fontsize=14, fontweight='bold', pad=30)

    save_chart(fig, output_dir, 'grade_matrix')


def chart_final_summary_table(results_dir: Path, output_dir: Path):
    """
    Chart 15: Final summary table with key metrics
    INSIGHT: One-page summary of all results
    """
    print("\n[15] Summary: Final table...")

    # Collect key metrics
    metrics = {}

    # Stepwise - max RPS
    stepwise_files = find_files(results_dir, 'throughput_stepwise_*.json')
    stepwise_files = {k: v for k, v in stepwise_files.items() if '_raw' not in str(v)}
    for gw, filepath in stepwise_files.items():
        data = load_summary_json(filepath)
        if data:
            metrics.setdefault(gw, {})['max_rps'] = data.get('summary', {}).get('max_stable_rps', 'N/A')
            metrics[gw]['p95'] = data.get('summary', {}).get('p95_at_max_stable_ms', 'N/A')

    # Chaos - amplification
    chaos_files = find_files(results_dir, 'chaos_resilience_*.json')
    chaos_files = {k: v for k, v in chaos_files.items() if '_raw' not in str(v)}
    for gw, filepath in chaos_files.items():
        data = load_summary_json(filepath)
        if data:
            metrics.setdefault(gw, {})['error_amp'] = data.get('analysis', {}).get('error_amplification', 'N/A')

    # Tools - rate
    tools_files = find_files(results_dir, 'tools_*.json')
    tools_files = {k: v for k, v in tools_files.items() if '_raw' not in str(v)}
    for gw, filepath in tools_files.items():
        data = load_summary_json(filepath)
        if data:
            rate = data.get('results', {}).get('tool_call_rate', 0)
            metrics.setdefault(gw, {})['tools'] = f'{rate*100:.0f}%' if isinstance(rate, (int, float)) else 'N/A'

    if not metrics:
        print("  No metrics found")
        return

    fig, ax = plt.subplots(figsize=(14, 5))
    ax.axis('off')

    table_data = []

    for gw in GATEWAY_ORDER:
        if gw not in metrics:
            continue

        m = metrics[gw]
        max_rps = m.get('max_rps', 'N/A')
        p95 = m.get('p95', 'N/A')
        error_amp = m.get('error_amp', 'N/A')
        tools = m.get('tools', 'N/A')

        max_rps_str = f'{int(max_rps):,}' if isinstance(max_rps, (int, float)) else str(max_rps)
        p95_str = f'{p95:.1f}ms' if isinstance(p95, (int, float)) else str(p95)
        error_amp_str = f'{error_amp:.2f}x' if isinstance(error_amp, (int, float)) else str(error_amp)

        table_data.append([get_label(gw), max_rps_str, p95_str, error_amp_str, tools])

    if not table_data:
        plt.close()
        return

    col_labels = ['Gateway', 'Max Stable RPS', 'p95 at Max', 'Error Amplification', 'Tool Calling']

    table = ax.table(
        cellText=table_data,
        colLabels=col_labels,
        colColours=['#d5dbdb'] * len(col_labels),
        loc='center',
        cellLoc='center',
    )
    table.auto_set_font_size(False)
    table.set_fontsize(11)
    table.scale(1.3, 2)

    ax.set_title('Final Benchmark Summary\n'
                 'Key metrics across all scenarios',
                 fontsize=14, fontweight='bold', pad=30)

    save_chart(fig, output_dir, 'final_summary')


# ============================================
# MAIN
# ============================================
def main():
    parser = argparse.ArgumentParser(description='Generate benchmark insight charts')
    parser.add_argument('results_dir', help='Path to results directory')
    parser.add_argument('--sample-rate', type=int, default=10,
                        help='Sample rate for raw files (default: 10 = every 10th point)')
    parser.add_argument('--charts', nargs='+',
                        help='Specific charts to generate (default: all)')

    args = parser.parse_args()

    results_dir = Path(args.results_dir)
    if not results_dir.exists():
        print(f"Error: Directory not found: {results_dir}")
        sys.exit(1)

    output_dir = results_dir / 'charts'
    output_dir.mkdir(exist_ok=True)

    print(f"=" * 60)
    print(f"Benchmark Insights Generator")
    print(f"=" * 60)
    print(f"Results:     {results_dir}")
    print(f"Output:      {output_dir}")
    print(f"Sample rate: 1/{args.sample_rate}")
    print(f"=" * 60)

    # Generate all charts
    chart_funcs = [
        ('stepwise_latency', lambda: chart_stepwise_latency_vs_rps(results_dir, output_dir)),
        ('stepwise_overhead', lambda: chart_stepwise_overhead(results_dir, output_dir)),
        ('stepwise_table', lambda: chart_stepwise_max_rps_table(results_dir, output_dir)),
        ('bursty_timeseries', lambda: chart_bursty_timeseries(results_dir, output_dir, args.sample_rate)),
        ('bursty_comparison', lambda: chart_bursty_comparison(results_dir, output_dir)),
        ('chaos_amplification', lambda: chart_chaos_error_amplification(results_dir, output_dir)),
        ('chaos_latency', lambda: chart_chaos_latency(results_dir, output_dir)),
        ('tools', lambda: chart_tools_success_rate(results_dir, output_dir)),
        ('payloads', lambda: chart_payloads_by_size(results_dir, output_dir)),
        ('latency_profiles', lambda: chart_latency_overhead_by_profile(results_dir, output_dir)),
        ('streaming', lambda: chart_streaming_validity(results_dir, output_dir)),
        ('grade_matrix', lambda: chart_grade_matrix(results_dir, output_dir)),
        ('final_summary', lambda: chart_final_summary_table(results_dir, output_dir)),
    ]

    for name, func in chart_funcs:
        if args.charts and name not in args.charts:
            continue
        try:
            func()
        except Exception as e:
            print(f"  Error generating {name}: {e}")

    print(f"\n{'=' * 60}")
    print(f"Done! Charts saved to: {output_dir}")
    print(f"{'=' * 60}")


if __name__ == '__main__':
    main()
