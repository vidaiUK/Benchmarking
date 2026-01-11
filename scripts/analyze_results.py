#!/usr/bin/env python3
"""
analyze_results.py - Comprehensive benchmark analysis and chart generation

Generates:
1. Stepwise comparison charts (RPS vs latency at each step)
2. Gateway comparison bar charts (throughput, latency)
3. Error rate analysis
4. Feature overhead analysis (L1 vs L2 vs L3)
5. Chaos resilience charts (with expected vs unexpected errors)
6. Node count / cluster economics chart
7. Summary tables and reports

Usage:
    python scripts/analyze_results.py results/<timestamp>
"""

import json
import os
import sys
from pathlib import Path
from collections import defaultdict
from datetime import datetime

try:
    import matplotlib.pyplot as plt
    import matplotlib.patches as mpatches
    from matplotlib.ticker import MaxNLocator
    import numpy as np
    MATPLOTLIB_AVAILABLE = True
except ImportError:
    MATPLOTLIB_AVAILABLE = False
    print("Warning: matplotlib not installed. Install with: pip install matplotlib numpy")

# Chart styling - professional colors
COLORS = {
    'baseline': '#6b7280',        # Gray
    'vidai_layer1': '#3b82f6',    # Blue - Layer 1 (base)
    'vidai_layer2': '#8b5cf6',    # Purple - Layer 2 (guardrails)
    'vidai_layer3': '#ec4899',    # Pink - Layer 3 (full enterprise)
    'litellm': '#dc2626',         # Red - LiteLLM
    'bifrost': '#16a34a',         # Green - Bifrost
    'portkey': '#f59e0b',         # Orange - Portkey
}

GATEWAY_NAMES = {
    'baseline': 'Baseline\n(Direct)',
    'vidai_layer1': 'VidaiServer L1\n(Base)',
    'vidai_layer2': 'VidaiServer L2\n(+Guardrails)',
    'vidai_layer3': 'VidaiServer L3\n(+PostgreSQL)',
    'litellm': 'LiteLLM\n(Python)',
    'bifrost': 'Bifrost\n(Go)',
    'portkey': 'Portkey\n(TypeScript)',
}

SHORT_NAMES = {
    'baseline': 'Baseline',
    'vidai_layer1': 'Vidai L1',
    'vidai_layer2': 'Vidai L2',
    'vidai_layer3': 'Vidai L3',
    'litellm': 'LiteLLM',
    'bifrost': 'Bifrost',
    'portkey': 'Portkey',
}

# Blog-friendly display labels
DISPLAY_LABELS = {
    'baseline': 'Baseline (Mock Direct)',
    'vidai_layer1': 'VidaiServer L1 (Base)',
    'vidai_layer2': 'VidaiServer L2 (Auth+Guard)',
    'vidai_layer3': 'VidaiServer L3 (Full Ent)',
    'bifrost': 'Bifrost (Go)',
    'litellm': 'LiteLLM (Python)',
    'portkey': 'Portkey (Node.js)',
}


def load_results(results_dir: Path) -> dict:
    """Load all JSON results from directory."""
    results = {}
    for json_file in results_dir.glob("*.json"):
        if json_file.name == "system_info.json":
            results['system_info'] = json.loads(json_file.read_text())
            continue
        try:
            data = json.loads(json_file.read_text())
            name = json_file.stem
            results[name] = data
        except json.JSONDecodeError as e:
            print(f"Warning: Could not parse {json_file}: {e}")
    return results


def extract_gateway_key(name: str) -> str:
    """Extract gateway key from result name."""
    name_lower = name.lower()
    for key in ['vidai_layer3', 'vidai_layer2', 'vidai_layer1', 'litellm', 'bifrost', 'portkey', 'baseline']:
        if key in name_lower:
            return key
    return 'unknown'


def create_stepwise_line_chart(results: dict, output_dir: Path):
    """Create line chart showing latency and errors vs RPS for each gateway."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find stepwise/throughput results with per-step data
    gateways_data = {}
    for name, data in results.items():
        if ('stepwise' in name or 'throughput' in name) and isinstance(data, dict):
            steps = data.get('steps', [])
            if len(steps) > 1:
                key = extract_gateway_key(name)
                gateways_data[key] = {
                    'name': SHORT_NAMES.get(key, key),
                    'steps': sorted(steps, key=lambda s: s.get('target_rps', 0))
                }

    if not gateways_data:
        print("  No per-step data for line chart")
        return

    # Use ggplot style if available
    try:
        plt.style.use('ggplot')
    except:
        pass

    # Create 2x2 subplot
    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    # Plot 1: p95 Latency vs RPS
    ax1 = axes[0, 0]
    for key, gw in gateways_data.items():
        rps_vals = [s.get('target_rps', 0) for s in gw['steps']]
        p95_vals = [s.get('p95_ms', 0) for s in gw['steps']]
        ax1.plot(rps_vals, p95_vals, marker='o', linewidth=2.5, markersize=6,
                 color=COLORS.get(key, '#000'), label=gw['name'])

    ax1.axhline(y=50, color='#f59e0b', linestyle='--', alpha=0.7, linewidth=2, label='50ms threshold')
    ax1.set_xlabel('Target RPS', fontsize=12)
    ax1.set_ylabel('p95 Latency (ms)', fontsize=12)
    ax1.set_title('p95 Latency vs Load', fontsize=14, fontweight='bold')
    ax1.legend(loc='upper left', fontsize=9)
    ax1.grid(True, alpha=0.3)
    ax1.set_yscale('log')

    # Plot 2: Error Rate vs RPS
    ax2 = axes[0, 1]
    for key, gw in gateways_data.items():
        rps_vals = [s.get('target_rps', 0) for s in gw['steps']]
        err_vals = [s.get('error_rate', 0) * 100 for s in gw['steps']]
        ax2.plot(rps_vals, err_vals, marker='s', linewidth=2.5, markersize=6,
                 color=COLORS.get(key, '#000'), label=gw['name'])

    ax2.axhline(y=5, color='#ef4444', linestyle='--', alpha=0.7, linewidth=2, label='5% error threshold')
    ax2.set_xlabel('Target RPS', fontsize=12)
    ax2.set_ylabel('Error Rate (%)', fontsize=12)
    ax2.set_title('Error Rate vs Load', fontsize=14, fontweight='bold')
    ax2.legend(loc='upper left', fontsize=9)
    ax2.grid(True, alpha=0.3)
    ax2.set_ylim(bottom=0)

    # Plot 3: Achieved RPS vs Target RPS
    ax3 = axes[1, 0]
    for key, gw in gateways_data.items():
        target_vals = [s.get('target_rps', 0) for s in gw['steps']]
        achieved_vals = [s.get('achieved_rps', 0) for s in gw['steps']]
        ax3.plot(target_vals, achieved_vals, marker='^', linewidth=2.5, markersize=6,
                 color=COLORS.get(key, '#000'), label=gw['name'])

    # Add diagonal line (ideal: achieved = target)
    max_rps = max(s.get('target_rps', 0) for gw in gateways_data.values() for s in gw['steps'])
    ax3.plot([0, max_rps], [0, max_rps], 'k--', alpha=0.3, label='Ideal (achieved=target)')
    ax3.set_xlabel('Target RPS', fontsize=12)
    ax3.set_ylabel('Achieved RPS', fontsize=12)
    ax3.set_title('Achieved vs Target RPS', fontsize=14, fontweight='bold')
    ax3.legend(loc='upper left', fontsize=9)
    ax3.grid(True, alpha=0.3)

    # Plot 4: Breaking Point Summary (bar chart)
    ax4 = axes[1, 1]
    max_stable = []
    labels = []
    colors = []
    for key in ['baseline', 'vidai_layer1', 'vidai_layer2', 'vidai_layer3', 'litellm', 'bifrost', 'portkey']:
        if key in gateways_data:
            gw = gateways_data[key]
            # Find max stable RPS (last step with <5% errors)
            stable_steps = [s for s in gw['steps'] if s.get('error_rate', 0) < 0.05]
            max_rps = stable_steps[-1]['achieved_rps'] if stable_steps else 0
            max_stable.append(max_rps)
            labels.append(SHORT_NAMES.get(key, key))
            colors.append(COLORS.get(key, '#6b7280'))

    bars = ax4.bar(range(len(labels)), max_stable, color=colors, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, max_stable):
        ax4.annotate(f'{val:,.0f}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax4.set_ylabel('Max Stable RPS (<5% errors)', fontsize=12)
    ax4.set_title('Maximum Stable Throughput', fontsize=14, fontweight='bold')
    ax4.set_xticks(range(len(labels)))
    ax4.set_xticklabels(labels, fontsize=10)
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Stepwise Load Test Analysis', fontsize=16, fontweight='bold', y=1.02)
    plt.tight_layout()

    fig.savefig(output_dir / 'stepwise_analysis.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'stepwise_analysis.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: stepwise_analysis.png")


def create_throughput_comparison(results: dict, output_dir: Path):
    """Create throughput bar chart comparing all gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Extract RPS data
    gateway_rps = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        # Get RPS from various possible locations
        rps = 0
        if 'successful_rps' in data:
            rps = data['successful_rps']
        elif 'rps' in data:
            rps = data['rps']
        elif 'summary' in data and 'peak_successful_rps' in data['summary']:
            rps = data['summary']['peak_successful_rps']

        if rps > 0 and (key not in gateway_rps or rps > gateway_rps[key]):
            gateway_rps[key] = rps

    if not gateway_rps:
        print("  No throughput data found")
        return

    # Sort by RPS
    sorted_keys = sorted(gateway_rps.keys(), key=lambda k: gateway_rps[k], reverse=True)

    fig, ax = plt.subplots(figsize=(12, 7))

    x = range(len(sorted_keys))
    values = [gateway_rps[k] for k in sorted_keys]
    colors = [COLORS.get(k, '#6b7280') for k in sorted_keys]
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]

    bars = ax.bar(x, values, color=colors, edgecolor='white', linewidth=2)

    # Add value labels
    max_val = max(values)
    for bar, val in zip(bars, values):
        pct = (val / max_val) * 100 if max_val > 0 else 0
        ax.annotate(f'{val:,.0f}\n({pct:.0f}%)',
                   xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                   xytext=(0, 5), textcoords='offset points',
                   ha='center', fontsize=11, fontweight='bold')

    ax.set_ylabel('Requests per Second', fontsize=14)
    ax.set_title('Throughput Comparison', fontsize=16, fontweight='bold')
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=12)
    ax.grid(axis='y', alpha=0.3)
    ax.set_ylim(0, max_val * 1.3)

    # Add "Higher is better" badge
    ax.annotate('HIGHER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    plt.tight_layout()
    fig.savefig(output_dir / 'throughput_comparison.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'throughput_comparison.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: throughput_comparison.png")


def create_node_count_chart(results: dict, output_dir: Path):
    """Create 'Cluster Economics' chart showing nodes required for 10k RPS."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Extract peak RPS data
    gateway_rps = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        key = extract_gateway_key(name)
        if key == 'unknown' or key == 'baseline':
            continue

        rps = 0
        if 'summary' in data and 'peak_successful_rps' in data['summary']:
            rps = data['summary']['peak_successful_rps']
        elif 'successful_rps' in data:
            rps = data['successful_rps']

        if rps > 0 and (key not in gateway_rps or rps > gateway_rps[key]):
            gateway_rps[key] = rps

    if not gateway_rps:
        print("  No data for node count chart")
        return

    target_total = 10000
    labels = []
    nodes_required = []
    colors = []

    for key in ['vidai_layer1', 'vidai_layer2', 'vidai_layer3', 'bifrost', 'litellm', 'portkey']:
        if key in gateway_rps:
            rps = gateway_rps[key]
            nodes = max(1, int(np.ceil(target_total / max(rps, 1))))
            labels.append(DISPLAY_LABELS.get(key, key).replace(' (', '\n('))
            nodes_required.append(nodes)
            colors.append(COLORS.get(key, '#6b7280'))

    if not labels:
        return

    fig, ax = plt.subplots(figsize=(12, 7))
    bars = ax.bar(labels, nodes_required, color=colors, alpha=0.85, edgecolor='black')

    for bar in bars:
        yval = bar.get_height()
        ax.text(bar.get_x() + bar.get_width()/2, yval + 0.1, f'{int(yval)} Nodes',
                ha='center', fontweight='bold', fontsize=11)

    ax.set_ylabel('Nodes Required for 10k RPS', fontsize=12, fontweight='bold')
    ax.set_title('Infrastructure Density: Nodes Required for 10,000 RPS', fontsize=16, pad=20)
    ax.grid(axis='y', alpha=0.3)

    # Add "Lower is better" badge
    ax.annotate('LOWER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    plt.tight_layout()
    fig.savefig(output_dir / 'node_count_comparison.png', dpi=150, bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: node_count_comparison.png")


def create_chaos_chart(results: dict, output_dir: Path):
    """Create chart showing chaos resilience with expected vs unexpected errors."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find chaos results
    chaos_data = {}
    for name, data in results.items():
        if 'chaos' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        # Extract chaos-specific metrics
        results_data = data.get('results', {})
        analysis = data.get('analysis', {})

        chaos_data[key] = {
            'total': results_data.get('total_requests', 0),
            'success': results_data.get('successful_requests', 0),
            'expected_errors': results_data.get('expected_errors', 0),
            'unexpected_errors': results_data.get('unexpected_errors', 0),
            'success_rate': results_data.get('success_rate', 0) * 100,
            'expected_rate': results_data.get('expected_error_rate', 0) * 100,
            'unexpected_rate': results_data.get('unexpected_error_rate', 0) * 100,
            'grade': analysis.get('grade', 'N/A'),
            'amplification': analysis.get('error_amplification', 1.0),
            'p95': data.get('latency', {}).get('p95_ms', 0),
        }

    if not chaos_data:
        print("  No chaos data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    sorted_keys = sorted(chaos_data.keys(), key=lambda k: -chaos_data[k]['unexpected_errors'])

    # Plot 1: Error breakdown (stacked bar)
    ax1 = axes[0, 0]
    x = range(len(sorted_keys))
    expected = [chaos_data[k]['expected_rate'] for k in sorted_keys]
    unexpected = [chaos_data[k]['unexpected_rate'] for k in sorted_keys]
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    ax1.bar(x, expected, label='Expected (Chaos)', color='#f59e0b', alpha=0.8)
    ax1.bar(x, unexpected, bottom=expected, label='Unexpected (Real)', color='#ef4444', alpha=0.9)
    ax1.set_ylabel('Error Rate (%)', fontsize=12)
    ax1.set_title('Error Classification', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.legend(loc='upper right')
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Resilience Grade
    ax2 = axes[0, 1]
    grades = [chaos_data[k]['grade'] for k in sorted_keys]
    grade_colors = {
        'A+': '#22c55e', 'A': '#22c55e',
        'B': '#84cc16', 'C': '#f59e0b',
        'D': '#f97316', 'F': '#ef4444'
    }
    bar_colors = [grade_colors.get(g, '#6b7280') for g in grades]
    grade_nums = {'A+': 5, 'A': 4, 'B': 3, 'C': 2, 'D': 1, 'F': 0}
    grade_vals = [grade_nums.get(g, 0) for g in grades]

    bars = ax2.bar(x, grade_vals, color=bar_colors, edgecolor='white', linewidth=2)
    for bar, grade in zip(bars, grades):
        ax2.annotate(grade, xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=14, fontweight='bold')
    ax2.set_ylabel('Resilience Score', fontsize=12)
    ax2.set_title('Resilience Grade', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.set_ylim(0, 6)
    ax2.set_yticks([0, 1, 2, 3, 4, 5])
    ax2.set_yticklabels(['F', 'D', 'C', 'B', 'A', 'A+'])
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Error Amplification
    ax3 = axes[1, 0]
    amplification = [chaos_data[k]['amplification'] for k in sorted_keys]
    amp_colors = ['#22c55e' if a <= 1.05 else '#f59e0b' if a <= 1.1 else '#ef4444' for a in amplification]
    bars = ax3.bar(x, amplification, color=amp_colors, edgecolor='white', linewidth=2)
    ax3.axhline(y=1.0, color='#000', linestyle='--', alpha=0.5, label='No amplification')
    for bar, val in zip(bars, amplification):
        ax3.annotate(f'{val:.2f}x', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Error Amplification', fontsize=12)
    ax3.set_title('Error Amplification Factor', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)
    ax3.legend()

    # Plot 4: Latency under chaos
    ax4 = axes[1, 1]
    p95_vals = [chaos_data[k]['p95'] for k in sorted_keys]
    bars = ax4.bar(x, p95_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, p95_vals):
        label = f'{val/1000:.1f}s' if val >= 1000 else f'{val:.0f}ms'
        ax4.annotate(label, xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax4.set_ylabel('p95 Latency (ms)', fontsize=12)
    ax4.set_title('Latency Under Chaos', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.grid(axis='y', alpha=0.3)
    if max(p95_vals) > min(p95_vals) * 20:
        ax4.set_yscale('log')

    plt.suptitle('Chaos Resilience Analysis', fontsize=16, fontweight='bold', y=1.02)
    plt.tight_layout()

    fig.savefig(output_dir / 'chaos_resilience.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'chaos_resilience.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: chaos_resilience.png")


def create_sanity_summary(results: dict, output_dir: Path):
    """Create summary chart for sanity test results."""
    if not MATPLOTLIB_AVAILABLE:
        return

    sanity_data = {}
    for name, data in results.items():
        if 'sanity' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        sanity_data[key] = {
            'passed': data.get('passed', 0),
            'failed': data.get('failed', 0),
            'status': data.get('status', 'UNKNOWN'),
        }

    if not sanity_data:
        print("  No sanity data found")
        return

    fig, ax = plt.subplots(figsize=(12, 6))

    sorted_keys = list(sanity_data.keys())
    x = range(len(sorted_keys))
    passed = [sanity_data[k]['passed'] for k in sorted_keys]
    failed = [sanity_data[k]['failed'] for k in sorted_keys]
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]

    ax.bar(x, passed, label='Passed', color='#22c55e', alpha=0.9)
    ax.bar(x, failed, bottom=passed, label='Failed', color='#ef4444', alpha=0.9)

    for i, (p, f) in enumerate(zip(passed, failed)):
        status = sanity_data[sorted_keys[i]]['status']
        color = '#22c55e' if status == 'PASSED' else '#ef4444'
        ax.annotate(status, xy=(i, p + f + 0.2),
                    ha='center', fontsize=10, fontweight='bold', color=color)

    ax.set_ylabel('Check Count', fontsize=12)
    ax.set_title('Sanity Test Results', fontsize=16, fontweight='bold')
    ax.set_xticks(x)
    ax.set_xticklabels(labels, fontsize=11)
    ax.legend(loc='upper right')
    ax.grid(axis='y', alpha=0.3)

    plt.tight_layout()
    fig.savefig(output_dir / 'sanity_results.png', dpi=150, bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: sanity_results.png")


def create_tools_chart(results: dict, output_dir: Path):
    """Create chart showing tool/function calling performance across gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find tools results
    tools_data = {}
    for name, data in results.items():
        if 'tools' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        # Extract tools-specific metrics
        results_data = data.get('results', {})
        analysis = data.get('analysis', {})
        latency = results_data.get('latency', {})

        tools_data[key] = {
            'total': results_data.get('total_requests', 0),
            'achieved_rps': results_data.get('achieved_rps', 0),
            'with_tool_calls': results_data.get('with_tool_calls', 0),
            'without_tool_calls': results_data.get('without_tool_calls', 0),
            'tool_call_rate': results_data.get('tool_call_rate', 0) * 100,
            'check_pass_rate': results_data.get('check_pass_rate', 0) * 100,
            'p50': latency.get('p50_ms', 0),
            'p95': latency.get('p95_ms', 0),
            'p99': latency.get('p99_ms', 0),
            'avg': latency.get('avg_ms', 0),
            'grade': analysis.get('grade', 'N/A'),
        }

    if not tools_data:
        print("  No tools data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    # Sort by tool call rate (best first)
    sorted_keys = sorted(tools_data.keys(), key=lambda k: -tools_data[k]['tool_call_rate'])
    x = range(len(sorted_keys))
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    # Plot 1: Tool Call Success Rate
    ax1 = axes[0, 0]
    tool_rates = [tools_data[k]['tool_call_rate'] for k in sorted_keys]
    bars = ax1.bar(x, tool_rates, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, tool_rates):
        ax1.annotate(f'{val:.1f}%', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=11, fontweight='bold')
    ax1.set_ylabel('Tool Call Rate (%)', fontsize=12)
    ax1.set_title('Tool Call Success Rate', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.set_ylim(0, 110)
    ax1.axhline(y=100, color='#22c55e', linestyle='--', alpha=0.5, label='100%')
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Latency Comparison (p50, p95, p99)
    ax2 = axes[0, 1]
    bar_width = 0.25
    x_arr = np.array(list(x))

    p50_vals = [tools_data[k]['p50'] for k in sorted_keys]
    p95_vals = [tools_data[k]['p95'] for k in sorted_keys]
    p99_vals = [tools_data[k]['p99'] for k in sorted_keys]

    ax2.bar(x_arr - bar_width, p50_vals, bar_width, label='p50', color='#3b82f6', alpha=0.8)
    ax2.bar(x_arr, p95_vals, bar_width, label='p95', color='#f59e0b', alpha=0.8)
    ax2.bar(x_arr + bar_width, p99_vals, bar_width, label='p99', color='#ef4444', alpha=0.8)

    ax2.set_ylabel('Latency (ms)', fontsize=12)
    ax2.set_title('Tool Calling Latency', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.legend(loc='upper right')
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Achieved RPS
    ax3 = axes[1, 0]
    rps_vals = [tools_data[k]['achieved_rps'] for k in sorted_keys]
    bars = ax3.bar(x, rps_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, rps_vals):
        ax3.annotate(f'{val:,}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Requests/sec', fontsize=12)
    ax3.set_title('Achieved RPS (Tool Calling)', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)

    # Plot 4: Grade Summary
    ax4 = axes[1, 1]
    grades = [tools_data[k]['grade'] for k in sorted_keys]
    grade_colors = {
        'A+': '#22c55e', 'A': '#22c55e',
        'B': '#84cc16', 'C': '#f59e0b',
        'D': '#f97316', 'F': '#ef4444'
    }
    bar_colors = [grade_colors.get(g, '#6b7280') for g in grades]
    grade_nums = {'A+': 5, 'A': 4, 'B': 3, 'C': 2, 'D': 1, 'F': 0}
    grade_vals = [grade_nums.get(g, 0) for g in grades]

    bars = ax4.bar(x, grade_vals, color=bar_colors, edgecolor='white', linewidth=2)
    for bar, grade in zip(bars, grades):
        ax4.annotate(grade, xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=14, fontweight='bold')
    ax4.set_ylabel('Tool Calling Score', fontsize=12)
    ax4.set_title('Tool Calling Grade', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.set_ylim(0, 6)
    ax4.set_yticks([0, 1, 2, 3, 4, 5])
    ax4.set_yticklabels(['F', 'D', 'C', 'B', 'A', 'A+'])
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Tool/Function Calling Performance', fontsize=18, fontweight='bold', y=1.02)
    plt.tight_layout()
    fig.savefig(output_dir / 'tools_performance.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'tools_performance.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: tools_performance.png")


def create_payload_chart(results: dict, output_dir: Path):
    """Create chart showing payload size impact across gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find payload results
    payload_data = {}
    for name, data in results.items():
        if 'payload' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        results_data = data.get('results', {})
        summary = data.get('summary', {})

        payload_data[key] = {
            'small': results_data.get('small', {}),
            'medium': results_data.get('medium', {}),
            'large': results_data.get('large', {}),
            'total': summary.get('total_requests', 0),
            'achieved_rps': summary.get('achieved_rps', 0),
        }

    if not payload_data:
        print("  No payload data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    sorted_keys = sorted(payload_data.keys(), key=lambda k: COLORS.get(k, '#000'))
    x = np.arange(len(sorted_keys))
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    # Plot 1: p95 by size (grouped bars)
    ax1 = axes[0, 0]
    bar_width = 0.25
    small_p95 = [payload_data[k].get('small', {}).get('p95', 0) for k in sorted_keys]
    medium_p95 = [payload_data[k].get('medium', {}).get('p95', 0) for k in sorted_keys]
    large_p95 = [payload_data[k].get('large', {}).get('p95', 0) for k in sorted_keys]

    ax1.bar(x - bar_width, small_p95, bar_width, label='Small (~500B)', color='#22c55e', alpha=0.8)
    ax1.bar(x, medium_p95, bar_width, label='Medium (~8KB)', color='#f59e0b', alpha=0.8)
    ax1.bar(x + bar_width, large_p95, bar_width, label='Large (~32KB)', color='#ef4444', alpha=0.8)

    ax1.set_ylabel('p95 Latency (ms)', fontsize=12)
    ax1.set_title('Latency by Payload Size', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.legend(loc='upper right')
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Request counts by size
    ax2 = axes[0, 1]
    small_reqs = [payload_data[k].get('small', {}).get('requests', 0) for k in sorted_keys]
    medium_reqs = [payload_data[k].get('medium', {}).get('requests', 0) for k in sorted_keys]
    large_reqs = [payload_data[k].get('large', {}).get('requests', 0) for k in sorted_keys]

    ax2.bar(x - bar_width, small_reqs, bar_width, label='Small', color='#22c55e', alpha=0.8)
    ax2.bar(x, medium_reqs, bar_width, label='Medium', color='#f59e0b', alpha=0.8)
    ax2.bar(x + bar_width, large_reqs, bar_width, label='Large', color='#ef4444', alpha=0.8)

    ax2.set_ylabel('Request Count', fontsize=12)
    ax2.set_title('Requests by Payload Size', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.legend(loc='upper right')
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Size impact ratio (large/small p95)
    ax3 = axes[1, 0]
    impact_ratio = []
    for k in sorted_keys:
        small = payload_data[k].get('small', {}).get('p95', 1)
        large = payload_data[k].get('large', {}).get('p95', 1)
        ratio = large / small if small > 0 else 0
        impact_ratio.append(ratio)

    bars = ax3.bar(x, impact_ratio, color=colors_list, edgecolor='white', linewidth=2)
    ax3.axhline(y=1.0, color='#000', linestyle='--', alpha=0.5, label='No impact')
    for bar, val in zip(bars, impact_ratio):
        ax3.annotate(f'{val:.1f}x', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Large/Small Ratio', fontsize=12)
    ax3.set_title('Payload Size Impact (Large vs Small)', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)

    # Plot 4: Achieved RPS
    ax4 = axes[1, 1]
    rps_vals = [payload_data[k]['achieved_rps'] for k in sorted_keys]
    bars = ax4.bar(x, rps_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, rps_vals):
        ax4.annotate(f'{val:,}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax4.set_ylabel('Requests/sec', fontsize=12)
    ax4.set_title('Achieved RPS (Mixed Payloads)', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Payload Size Performance', fontsize=18, fontweight='bold', y=1.02)
    plt.tight_layout()
    fig.savefig(output_dir / 'payload_performance.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'payload_performance.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: payload_performance.png")


def create_latency_chart(results: dict, output_dir: Path):
    """Create chart showing realistic latency overhead across gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find latency results (may have multiple profiles: fast, medium, slow)
    latency_data = defaultdict(dict)
    for name, data in results.items():
        if 'latency' not in name.lower() or 'streaming' in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        config = data.get('config', {})
        profile = config.get('latency_profile', 'unknown')
        results_data = data.get('results', {})
        analysis = data.get('analysis', {})

        latency_data[key][profile] = {
            'injected_ms': config.get('injected_latency_ms', 0),
            'total_p95': results_data.get('total_latency', {}).get('p95_ms', 0),
            'overhead_p95': results_data.get('overhead', {}).get('p95_ms', 0),
            'overhead_avg': results_data.get('overhead', {}).get('avg_ms', 0),
            'achieved_rps': results_data.get('achieved_rps', 0),
            'grade': analysis.get('grade', 'N/A'),
        }

    if not latency_data:
        print("  No latency data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    sorted_keys = sorted(latency_data.keys(), key=lambda k: COLORS.get(k, '#000'))
    x = np.arange(len(sorted_keys))
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    # Determine which profiles exist
    all_profiles = set()
    for k in sorted_keys:
        all_profiles.update(latency_data[k].keys())
    profiles = sorted(all_profiles)

    # Plot 1: Overhead by profile
    ax1 = axes[0, 0]
    bar_width = 0.8 / max(len(profiles), 1)
    profile_colors = {'fast': '#22c55e', 'medium': '#f59e0b', 'slow': '#ef4444'}

    for i, profile in enumerate(profiles):
        overhead_vals = [latency_data[k].get(profile, {}).get('overhead_p95', 0) for k in sorted_keys]
        offset = (i - len(profiles)/2 + 0.5) * bar_width
        ax1.bar(x + offset, overhead_vals, bar_width, label=f'{profile.title()}',
               color=profile_colors.get(profile, '#6b7280'), alpha=0.8)

    ax1.set_ylabel('Overhead p95 (ms)', fontsize=12)
    ax1.set_title('Proxy Overhead by Latency Profile', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.legend(loc='upper right')
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Average overhead (single profile or first available)
    ax2 = axes[0, 1]
    first_profile = profiles[0] if profiles else 'fast'
    avg_overhead = [latency_data[k].get(first_profile, {}).get('overhead_avg', 0) for k in sorted_keys]
    bars = ax2.bar(x, avg_overhead, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, avg_overhead):
        ax2.annotate(f'{val:.1f}ms', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax2.set_ylabel('Avg Overhead (ms)', fontsize=12)
    ax2.set_title(f'Average Proxy Overhead ({first_profile.title()} Profile)', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Achieved RPS
    ax3 = axes[1, 0]
    rps_vals = [latency_data[k].get(first_profile, {}).get('achieved_rps', 0) for k in sorted_keys]
    bars = ax3.bar(x, rps_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, rps_vals):
        ax3.annotate(f'{val:,}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Requests/sec', fontsize=12)
    ax3.set_title('Achieved RPS (Realistic Latency)', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)

    # Plot 4: Grade
    ax4 = axes[1, 1]
    grades = [latency_data[k].get(first_profile, {}).get('grade', 'N/A') for k in sorted_keys]
    grade_colors = {
        'A+': '#22c55e', 'A': '#22c55e',
        'B': '#84cc16', 'C': '#f59e0b',
        'D': '#f97316', 'F': '#ef4444'
    }
    bar_colors = [grade_colors.get(g, '#6b7280') for g in grades]
    grade_nums = {'A+': 5, 'A': 4, 'B': 3, 'C': 2, 'D': 1, 'F': 0, 'N/A': 0}
    grade_vals = [grade_nums.get(g, 0) for g in grades]

    bars = ax4.bar(x, grade_vals, color=bar_colors, edgecolor='white', linewidth=2)
    for bar, grade in zip(bars, grades):
        ax4.annotate(grade, xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=14, fontweight='bold')
    ax4.set_ylabel('Score', fontsize=12)
    ax4.set_title('Latency Overhead Grade', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.set_ylim(0, 6)
    ax4.set_yticks([0, 1, 2, 3, 4, 5])
    ax4.set_yticklabels(['F', 'D', 'C', 'B', 'A', 'A+'])
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Realistic Latency Performance', fontsize=18, fontweight='bold', y=1.02)
    plt.tight_layout()
    fig.savefig(output_dir / 'latency_performance.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'latency_performance.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: latency_performance.png")


def create_streaming_chart(results: dict, output_dir: Path):
    """Create chart showing streaming (SSE) performance across gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find streaming results
    streaming_data = {}
    for name, data in results.items():
        if 'streaming' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        results_data = data.get('results', {})
        analysis = data.get('analysis', {})
        latency = results_data.get('latency', {})
        chunks = results_data.get('chunks', {})

        streaming_data[key] = {
            'p50': latency.get('p50_ms', 0),
            'p95': latency.get('p95_ms', 0),
            'p99': latency.get('p99_ms', 0),
            'avg_chunks': chunks.get('avg', 0),
            'achieved_rps': results_data.get('achieved_rps', 0),
            'valid_rate': results_data.get('valid_rate', 0) * 100,
            'grade': analysis.get('grade', 'N/A'),
        }

    if not streaming_data:
        print("  No streaming data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    sorted_keys = sorted(streaming_data.keys(), key=lambda k: -streaming_data[k]['valid_rate'])
    x = np.arange(len(sorted_keys))
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    # Plot 1: Valid stream rate
    ax1 = axes[0, 0]
    valid_rates = [streaming_data[k]['valid_rate'] for k in sorted_keys]
    bars = ax1.bar(x, valid_rates, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, valid_rates):
        ax1.annotate(f'{val:.1f}%', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=11, fontweight='bold')
    ax1.set_ylabel('Valid Stream Rate (%)', fontsize=12)
    ax1.set_title('Streaming Success Rate', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.set_ylim(0, 110)
    ax1.axhline(y=100, color='#22c55e', linestyle='--', alpha=0.5)
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Latency
    ax2 = axes[0, 1]
    bar_width = 0.25
    p50_vals = [streaming_data[k]['p50'] for k in sorted_keys]
    p95_vals = [streaming_data[k]['p95'] for k in sorted_keys]
    p99_vals = [streaming_data[k]['p99'] for k in sorted_keys]

    ax2.bar(x - bar_width, p50_vals, bar_width, label='p50', color='#3b82f6', alpha=0.8)
    ax2.bar(x, p95_vals, bar_width, label='p95', color='#f59e0b', alpha=0.8)
    ax2.bar(x + bar_width, p99_vals, bar_width, label='p99', color='#ef4444', alpha=0.8)

    ax2.set_ylabel('Latency (ms)', fontsize=12)
    ax2.set_title('Streaming Latency', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.legend(loc='upper right')
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Average chunks per response
    ax3 = axes[1, 0]
    chunk_vals = [streaming_data[k]['avg_chunks'] for k in sorted_keys]
    bars = ax3.bar(x, chunk_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, chunk_vals):
        ax3.annotate(f'{val:.1f}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Avg Chunks/Response', fontsize=12)
    ax3.set_title('SSE Chunks per Response', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)

    # Plot 4: Achieved RPS
    ax4 = axes[1, 1]
    rps_vals = [streaming_data[k]['achieved_rps'] for k in sorted_keys]
    bars = ax4.bar(x, rps_vals, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, rps_vals):
        ax4.annotate(f'{val:,}', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax4.set_ylabel('Requests/sec', fontsize=12)
    ax4.set_title('Achieved RPS (Streaming)', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Streaming (SSE) Performance', fontsize=18, fontweight='bold', y=1.02)
    plt.tight_layout()
    fig.savefig(output_dir / 'streaming_performance.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'streaming_performance.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: streaming_performance.png")


def create_bursty_chart(results: dict, output_dir: Path):
    """Create chart showing bursty traffic handling across gateways."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find bursty results (may have multiple patterns)
    bursty_data = defaultdict(dict)
    for name, data in results.items():
        if 'bursty' not in name.lower():
            continue

        key = extract_gateway_key(name)
        if key == 'unknown':
            continue

        config = data.get('config', {})
        pattern = config.get('pattern', 'unknown')
        results_data = data.get('results', {})
        analysis = data.get('analysis', {})
        latency = results_data.get('latency', {})

        bursty_data[key][pattern] = {
            'max_rps': config.get('max_rps', 0),
            'p95': latency.get('p95_ms', 0),
            'p99': latency.get('p99_ms', 0),
            'max': latency.get('max_ms', 0),
            'achieved_rps': results_data.get('average_rps', 0),
            'success_rate': results_data.get('success_rate', 0) * 100,
            'error_rate': results_data.get('error_rate', 0) * 100,
            'grade': analysis.get('grade', 'N/A'),
        }

    if not bursty_data:
        print("  No bursty data found")
        return

    fig, axes = plt.subplots(2, 2, figsize=(16, 12))

    sorted_keys = sorted(bursty_data.keys(), key=lambda k: COLORS.get(k, '#000'))
    x = np.arange(len(sorted_keys))
    labels = [SHORT_NAMES.get(k, k) for k in sorted_keys]
    colors_list = [COLORS.get(k, '#6b7280') for k in sorted_keys]

    # Get patterns
    all_patterns = set()
    for k in sorted_keys:
        all_patterns.update(bursty_data[k].keys())
    patterns = sorted(all_patterns)
    first_pattern = patterns[0] if patterns else 'spike'

    # Plot 1: Success rate under burst
    ax1 = axes[0, 0]
    success_rates = [bursty_data[k].get(first_pattern, {}).get('success_rate', 0) for k in sorted_keys]
    bars = ax1.bar(x, success_rates, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, success_rates):
        ax1.annotate(f'{val:.1f}%', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=11, fontweight='bold')
    ax1.set_ylabel('Success Rate (%)', fontsize=12)
    ax1.set_title(f'Success Under Burst ({first_pattern.title()} Pattern)', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax1.set_ylim(0, 110)
    ax1.axhline(y=100, color='#22c55e', linestyle='--', alpha=0.5)
    ax1.grid(axis='y', alpha=0.3)

    # Plot 2: Max latency (stress indicator)
    ax2 = axes[0, 1]
    max_lat = [bursty_data[k].get(first_pattern, {}).get('max', 0) for k in sorted_keys]
    bars = ax2.bar(x, max_lat, color=colors_list, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, max_lat):
        ax2.annotate(f'{val:.0f}ms', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax2.set_ylabel('Max Latency (ms)', fontsize=12)
    ax2.set_title('Peak Latency During Burst', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax2.grid(axis='y', alpha=0.3)

    # Plot 3: Error rate
    ax3 = axes[1, 0]
    error_rates = [bursty_data[k].get(first_pattern, {}).get('error_rate', 0) for k in sorted_keys]
    bar_colors = ['#22c55e' if e < 1 else '#f59e0b' if e < 5 else '#ef4444' for e in error_rates]
    bars = ax3.bar(x, error_rates, color=bar_colors, edgecolor='white', linewidth=2)
    for bar, val in zip(bars, error_rates):
        ax3.annotate(f'{val:.2f}%', xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=10, fontweight='bold')
    ax3.set_ylabel('Error Rate (%)', fontsize=12)
    ax3.set_title('Error Rate Under Burst', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax3.grid(axis='y', alpha=0.3)

    # Plot 4: Grade
    ax4 = axes[1, 1]
    grades = [bursty_data[k].get(first_pattern, {}).get('grade', 'N/A') for k in sorted_keys]
    grade_colors = {
        'A+': '#22c55e', 'A': '#22c55e',
        'B': '#84cc16', 'C': '#f59e0b',
        'D': '#f97316', 'F': '#ef4444'
    }
    bar_colors = [grade_colors.get(g, '#6b7280') for g in grades]
    grade_nums = {'A+': 5, 'A': 4, 'B': 3, 'C': 2, 'D': 1, 'F': 0, 'N/A': 0}
    grade_vals = [grade_nums.get(g, 0) for g in grades]

    bars = ax4.bar(x, grade_vals, color=bar_colors, edgecolor='white', linewidth=2)
    for bar, grade in zip(bars, grades):
        ax4.annotate(grade, xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords='offset points', ha='center', fontsize=14, fontweight='bold')
    ax4.set_ylabel('Score', fontsize=12)
    ax4.set_title('Burst Handling Grade', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(labels, fontsize=10, rotation=45, ha='right')
    ax4.set_ylim(0, 6)
    ax4.set_yticks([0, 1, 2, 3, 4, 5])
    ax4.set_yticklabels(['F', 'D', 'C', 'B', 'A', 'A+'])
    ax4.grid(axis='y', alpha=0.3)

    plt.suptitle('Bursty Traffic Performance', fontsize=18, fontweight='bold', y=1.02)
    plt.tight_layout()
    fig.savefig(output_dir / 'bursty_performance.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'bursty_performance.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: bursty_performance.png")


def create_summary_table(results: dict, output_dir: Path):
    """Create markdown summary table."""
    lines = ["# Benchmark Results Summary\n"]
    lines.append(f"Generated: {datetime.now().isoformat()}\n")

    # System info
    if 'system_info' in results:
        info = results['system_info']
        lines.append("## System Information\n")
        if 'cpu' in info:
            lines.append(f"- **CPU**: {info['cpu'].get('model', 'Unknown')}")
            lines.append(f"- **Cores**: {info['cpu'].get('cores', 'Unknown')}")
        if 'memory' in info:
            lines.append(f"- **Memory**: {info['memory'].get('total_gb', 'Unknown')} GB")
        if 'os' in info:
            lines.append(f"- **OS**: {info['os'].get('name', 'Unknown')}")
        lines.append("")

    # Results summary - organized by test type
    test_types = defaultdict(dict)
    for name, data in results.items():
        if name == 'system_info':
            continue
        key = extract_gateway_key(name)
        test_type = name.split('_')[0]  # sanity, throughput, chaos
        test_types[test_type][key] = data

    for test_type, gateways in sorted(test_types.items()):
        lines.append(f"## {test_type.title()} Results\n")

        if test_type == 'sanity':
            lines.append("| Gateway | Passed | Failed | Status |")
            lines.append("|---------|--------|--------|--------|")
            for key, data in sorted(gateways.items()):
                display = SHORT_NAMES.get(key, key)
                passed = data.get('passed', 0)
                failed = data.get('failed', 0)
                status = data.get('status', 'UNKNOWN')
                lines.append(f"| {display} | {passed} | {failed} | {status} |")

        elif test_type == 'throughput':
            lines.append("| Gateway | Max Stable RPS | p95 Latency | p99 Latency |")
            lines.append("|---------|----------------|-------------|-------------|")
            for key, data in sorted(gateways.items()):
                display = SHORT_NAMES.get(key, key)
                summary = data.get('summary', {})
                rps = summary.get('max_stable_rps', 'N/A')
                p95 = summary.get('p95_at_max_stable_ms', 'N/A')
                p99 = summary.get('p99_at_max_stable_ms', 'N/A')
                if isinstance(rps, (int, float)):
                    rps = f"{rps:,.0f}"
                if isinstance(p95, (int, float)):
                    p95 = f"{p95:.2f}ms"
                if isinstance(p99, (int, float)):
                    p99 = f"{p99:.2f}ms"
                lines.append(f"| {display} | {rps} | {p95} | {p99} |")

        elif test_type == 'chaos':
            lines.append("| Gateway | Success Rate | Expected Err | Unexpected Err | Grade |")
            lines.append("|---------|--------------|--------------|----------------|-------|")
            for key, data in sorted(gateways.items()):
                display = SHORT_NAMES.get(key, key)
                r = data.get('results', {})
                a = data.get('analysis', {})
                success = r.get('success_rate', 0) * 100
                expected = r.get('expected_error_rate', 0) * 100
                unexpected = r.get('unexpected_error_rate', 0) * 100
                grade = a.get('grade', 'N/A')
                lines.append(f"| {display} | {success:.1f}% | {expected:.1f}% | {unexpected:.1f}% | {grade} |")

        lines.append("")

    # Write summary
    summary_path = output_dir / 'SUMMARY.md'
    summary_path.write_text('\n'.join(lines))
    print(f"  Created: SUMMARY.md")

    return '\n'.join(lines)


def main():
    if len(sys.argv) < 2:
        print("Usage: python analyze_results.py <results_dir>")
        print("Example: python analyze_results.py results/20240109_120000")
        sys.exit(1)

    results_dir = Path(sys.argv[1])
    if not results_dir.exists():
        print(f"Error: Results directory not found: {results_dir}")
        sys.exit(1)

    print(f"Analyzing results from: {results_dir}")
    results = load_results(results_dir)

    if not results:
        print("No results found!")
        sys.exit(1)

    print(f"Found {len(results)} result files")

    # Create charts directory
    charts_dir = results_dir / 'charts'
    charts_dir.mkdir(exist_ok=True)

    print("\nGenerating charts...")

    if MATPLOTLIB_AVAILABLE:
        create_stepwise_line_chart(results, charts_dir)
        create_throughput_comparison(results, charts_dir)
        create_node_count_chart(results, charts_dir)
        create_chaos_chart(results, charts_dir)
        create_tools_chart(results, charts_dir)
        create_payload_chart(results, charts_dir)
        create_latency_chart(results, charts_dir)
        create_streaming_chart(results, charts_dir)
        create_bursty_chart(results, charts_dir)
    else:
        print("  Skipping charts (matplotlib not available)")
        print("  Install with: pip install matplotlib numpy")

    # Create summary
    summary = create_summary_table(results, charts_dir)
    print("\n" + summary)

    print(f"\nAnalysis complete! Results in: {charts_dir}")


if __name__ == '__main__':
    main()
