#!/usr/bin/env python3
"""
generate_blog_charts.py - Generate publication-quality charts from benchmark results

Usage:
    python scripts/generate_blog_charts.py results/<timestamp>

Output:
    results/<timestamp>/charts/*.png
    results/<timestamp>/charts/*.svg (for blog embedding)
"""

import json
import os
import sys
from pathlib import Path

try:
    import matplotlib.pyplot as plt
    import matplotlib.patches as mpatches
    MATPLOTLIB_AVAILABLE = True
except ImportError:
    MATPLOTLIB_AVAILABLE = False
    print("Warning: matplotlib not installed. Install with: pip install matplotlib")

# Chart styling
COLORS = {
    'vidai': '#2563eb',           # Blue - VidaiServer (generic)
    'vidai_layer1': '#3b82f6',    # Light blue - Layer 1 (base)
    'vidai_layer2': '#8b5cf6',    # Purple - Layer 2 (token+guard)
    'vidai_layer3': '#ec4899',    # Pink - Layer 3 (full enterprise)
    'litellm': '#dc2626',         # Red - LiteLLM
    'bifrost': '#16a34a',         # Green - Bifrost
    'portkey': '#f59e0b',         # Orange - Portkey
    'baseline': '#6b7280',        # Gray
}

# Gateway display names
GATEWAY_NAMES = {
    'vidai': 'VidaiServer\n(Rust)',
    'vidai_layer1': 'VidaiServer L1\n(Base)',
    'vidai_layer2': 'VidaiServer L2\n(Token+Guard)',
    'vidai_layer3': 'VidaiServer L3\n(Full Enterprise)',
    'litellm': 'LiteLLM\n(Python)',
    'bifrost': 'Bifrost\n(Go)',
    'portkey': 'Portkey\n(TypeScript)',
}

# Short names for compact display
GATEWAY_SHORT_NAMES = {
    'vidai': 'Vidai',
    'vidai_layer1': 'Vidai L1',
    'vidai_layer2': 'Vidai L2',
    'vidai_layer3': 'Vidai L3',
    'litellm': 'LiteLLM',
    'bifrost': 'Bifrost',
    'portkey': 'Portkey',
}

def get_gateway_key(name):
    """Extract gateway key from result name (e.g., 'quick_vidai_layer1' -> 'vidai_layer1')."""
    name_lower = name.lower()
    # Check for VidaiServer layers first (more specific)
    if 'vidai_layer3' in name_lower or 'vidai-layer3' in name_lower:
        return 'vidai_layer3'
    if 'vidai_layer2' in name_lower or 'vidai-layer2' in name_lower:
        return 'vidai_layer2'
    if 'vidai_layer1' in name_lower or 'vidai-layer1' in name_lower:
        return 'vidai_layer1'
    # Generic gateway keys
    for key in ['vidai', 'litellm', 'bifrost', 'portkey', 'baseline']:
        if key in name_lower:
            return key
    return None

def load_json_results(results_dir: Path) -> dict:
    """Load all JSON result files from directory."""
    results = {}
    for json_file in results_dir.glob("*.json"):
        if json_file.name == "system_info.json":
            results['system_info'] = json.loads(json_file.read_text())
        else:
            try:
                data = json.loads(json_file.read_text())
                results[json_file.stem] = data
            except json.JSONDecodeError:
                print(f"Warning: Could not parse {json_file}")
    return results


def create_throughput_chart(results: dict, output_dir: Path):
    """Create RPS comparison bar chart with proper gateway names and colors."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Extract RPS data from results
    rps_data = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        if isinstance(data, dict) and 'metrics' in data:
            metrics = data['metrics']
            if 'throughput' in metrics:
                rps = metrics['throughput'].get('rps', 0)
                gateway_key = get_gateway_key(name)
                rps_data[name] = {
                    'rps': rps,
                    'gateway_key': gateway_key,
                }

    if not rps_data:
        print("No throughput data found for chart")
        return

    # Sort by RPS (highest first)
    sorted_names = sorted(rps_data.keys(), key=lambda n: rps_data[n]['rps'], reverse=True)

    # Create chart
    fig, ax = plt.subplots(figsize=(10, 6))

    x = range(len(sorted_names))
    values = [rps_data[n]['rps'] for n in sorted_names]
    colors = [COLORS.get(rps_data[n]['gateway_key'], '#6b7280') for n in sorted_names]
    display_names = [GATEWAY_NAMES.get(rps_data[n]['gateway_key'], n) for n in sorted_names]

    bars = ax.bar(x, values, color=colors, edgecolor='white', linewidth=1.5)

    # Add value labels on bars
    max_val = max(values)
    for bar, value in zip(bars, values):
        height = bar.get_height()
        # Show percentage of max for context
        pct_of_max = (value / max_val) * 100
        label = f'{value:,.0f}\n({pct_of_max:.0f}%)'
        ax.annotate(label,
                    xy=(bar.get_x() + bar.get_width() / 2, height),
                    xytext=(0, 3),
                    textcoords="offset points",
                    ha='center', va='bottom', fontsize=10, fontweight='bold')

    ax.set_ylabel('Requests per Second', fontsize=12)
    ax.set_title('Throughput Comparison', fontsize=14, fontweight='bold')
    ax.set_xticks(x)
    ax.set_xticklabels(display_names, fontsize=10)
    ax.grid(axis='y', alpha=0.3)

    # Add "Higher is better" annotation with prominent badge
    ax.annotate('↑ HIGHER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    plt.tight_layout()

    # Save
    fig.savefig(output_dir / 'throughput.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'throughput.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: throughput.png, throughput.svg")


def create_latency_chart(results: dict, output_dir: Path):
    """Create latency comparison chart with log scale to show real differences."""
    if not MATPLOTLIB_AVAILABLE:
        return

    latency_data = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        if isinstance(data, dict) and 'metrics' in data:
            metrics = data['metrics']
            if 'latency' in metrics:
                gateway_key = get_gateway_key(name)
                latency_data[name] = {
                    'avg': metrics['latency'].get('avg_ms', 0),
                    'p50': metrics['latency'].get('p50_ms', 0),
                    'p95': metrics['latency'].get('p95_ms', 0),
                    'p99': metrics['latency'].get('p99_ms', 0),
                    'gateway_key': gateway_key,
                }

    if not latency_data:
        print("No latency data found for chart")
        return

    # Sort by p95 latency for better visualization
    sorted_names = sorted(latency_data.keys(), key=lambda n: latency_data[n]['p95'])

    # Create figure with 2 subplots: log scale overview + linear scale zoomed
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 6))

    # --- LEFT CHART: Log scale showing all gateways ---
    x = range(len(sorted_names))
    p95_vals = [max(latency_data[n]['p95'], 0.01) for n in sorted_names]  # Avoid log(0)
    avg_vals = [max(latency_data[n]['avg'], 0.01) for n in sorted_names]

    # Get colors based on gateway
    colors = [COLORS.get(latency_data[n]['gateway_key'], '#6b7280') for n in sorted_names]
    display_names = [GATEWAY_NAMES.get(latency_data[n]['gateway_key'], n) for n in sorted_names]

    bars = ax1.bar(x, p95_vals, color=colors, edgecolor='white', linewidth=1.5, alpha=0.8)

    # Add value labels
    for i, (bar, val) in enumerate(zip(bars, p95_vals)):
        height = bar.get_height()
        label = f'{val:.2f}ms' if val < 10 else f'{val:.0f}ms'
        ax1.annotate(label,
                    xy=(bar.get_x() + bar.get_width() / 2, height),
                    xytext=(0, 3),
                    textcoords="offset points",
                    ha='center', va='bottom', fontsize=10, fontweight='bold')

    ax1.set_yscale('log')
    ax1.set_ylabel('p95 Latency (ms) - Log Scale', fontsize=12)
    ax1.set_title('Latency Comparison (All Gateways)', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(display_names, fontsize=10)
    ax1.grid(axis='y', alpha=0.3, which='both')

    # Add reference lines
    ax1.axhline(y=1, color='green', linestyle='--', alpha=0.5, linewidth=1)
    ax1.axhline(y=10, color='orange', linestyle='--', alpha=0.5, linewidth=1)
    ax1.axhline(y=100, color='red', linestyle='--', alpha=0.5, linewidth=1)
    ax1.text(len(x)-0.5, 1.2, '1ms', fontsize=8, color='green', alpha=0.7)
    ax1.text(len(x)-0.5, 12, '10ms', fontsize=8, color='orange', alpha=0.7)
    ax1.text(len(x)-0.5, 120, '100ms', fontsize=8, color='red', alpha=0.7)

    ax1.annotate('↓ LOWER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#ef4444', edgecolor='none'))

    # --- RIGHT CHART: Linear scale zoomed on fast gateways ---
    # Filter to show only fast gateways (p95 < 10ms)
    fast_gateways = [(n, latency_data[n]) for n in sorted_names if latency_data[n]['p95'] < 10]

    if len(fast_gateways) >= 2:
        fast_names = [n for n, _ in fast_gateways]
        fast_p95 = [d['p95'] for _, d in fast_gateways]
        fast_avg = [d['avg'] for _, d in fast_gateways]
        fast_colors = [COLORS.get(d['gateway_key'], '#6b7280') for _, d in fast_gateways]
        fast_display = [GATEWAY_NAMES.get(d['gateway_key'], n) for n, d in fast_gateways]

        x2 = range(len(fast_names))
        width = 0.35

        bars1 = ax2.bar([i - width/2 for i in x2], fast_avg, width, label='Average',
                       color=fast_colors, alpha=0.6, edgecolor='white')
        bars2 = ax2.bar([i + width/2 for i in x2], fast_p95, width, label='p95',
                       color=fast_colors, edgecolor='white', linewidth=1.5)

        # Add value labels
        for bar, val in zip(bars1, fast_avg):
            ax2.annotate(f'{val:.2f}',
                        xy=(bar.get_x() + bar.get_width() / 2, bar.get_height()),
                        xytext=(0, 2), textcoords="offset points",
                        ha='center', va='bottom', fontsize=9)
        for bar, val in zip(bars2, fast_p95):
            ax2.annotate(f'{val:.2f}',
                        xy=(bar.get_x() + bar.get_width() / 2, bar.get_height()),
                        xytext=(0, 2), textcoords="offset points",
                        ha='center', va='bottom', fontsize=9, fontweight='bold')

        ax2.set_ylabel('Latency (ms) - Linear Scale', fontsize=12)
        ax2.set_title('Fast Gateways Comparison (Zoomed)', fontsize=14, fontweight='bold')
        ax2.set_xticks(x2)
        ax2.set_xticklabels(fast_display, fontsize=10)
        ax2.legend(loc='upper right')
        ax2.grid(axis='y', alpha=0.3)

        # Show the multiplier difference
        if len(fast_p95) >= 2:
            fastest = min(fast_p95)
            for i, val in enumerate(fast_p95):
                if val > fastest:
                    multiplier = val / fastest
                    ax2.annotate(f'{multiplier:.1f}x slower',
                                xy=(i + width/2, val),
                                xytext=(0, 15), textcoords="offset points",
                                ha='center', fontsize=8, color='#666',
                                arrowprops=dict(arrowstyle='->', color='#666', lw=0.5))

        ax2.annotate('↓ LOWER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                    fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                    bbox=dict(boxstyle='round,pad=0.3', facecolor='#ef4444', edgecolor='none'))
    else:
        ax2.text(0.5, 0.5, 'Not enough fast gateways\nfor comparison',
                ha='center', va='center', transform=ax2.transAxes, fontsize=12)
        ax2.set_title('Fast Gateways Comparison', fontsize=14, fontweight='bold')

    plt.tight_layout()

    fig.savefig(output_dir / 'latency.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'latency.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: latency.png, latency.svg")


def create_error_rate_chart(results: dict, output_dir: Path):
    """Create error rate chart with proper context."""
    if not MATPLOTLIB_AVAILABLE:
        return

    error_data = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        if isinstance(data, dict) and 'metrics' in data:
            metrics = data['metrics']
            if 'errors' in metrics:
                error_data[name] = {
                    'rate': metrics['errors'].get('actual_rate', 0) * 100,
                    'count': metrics['errors'].get('count', 0),
                    'total': metrics['errors'].get('total', 0),
                }

    if not error_data:
        print("No error data found for chart")
        return

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 5))

    names = list(error_data.keys())
    rates = [error_data[n]['rate'] for n in names]
    counts = [error_data[n]['count'] for n in names]
    totals = [error_data[n]['total'] for n in names]

    # Left chart: Error Rate %
    bars1 = ax1.bar(names, rates, color='#ef4444', edgecolor='white')
    ax1.set_ylabel('Error Rate (%)', fontsize=12)
    ax1.set_title('Error Rate', fontsize=14, fontweight='bold')
    ax1.tick_params(axis='x', rotation=45)
    ax1.axhline(y=1.0, color='orange', linestyle='--', alpha=0.7, label='1% threshold')
    ax1.axhline(y=5.0, color='red', linestyle='--', alpha=0.7, label='5% threshold')
    ax1.legend(loc='upper right', fontsize=8)

    # Add "Lower is better" annotation
    ax1.annotate('↓ Lower is better', xy=(0.02, 0.98), xycoords='axes fraction',
                fontsize=9, color='green', ha='left', va='top')

    # Right chart: Context (failed / total)
    ax2.barh(names, totals, color='#d1d5db', label='Total Requests')
    ax2.barh(names, counts, color='#ef4444', label='Failed Requests')
    ax2.set_xlabel('Requests', fontsize=12)
    ax2.set_title('Error Context (Failed / Total)', fontsize=14, fontweight='bold')
    ax2.legend(loc='lower right', fontsize=8)

    # Add labels
    for i, (name, count, total) in enumerate(zip(names, counts, totals)):
        if total > 0:
            pct = (count / total) * 100
            ax2.annotate(f'{count:,} / {total:,} ({pct:.2f}%)',
                        xy=(total, i), xytext=(5, 0),
                        textcoords='offset points', va='center', fontsize=8)

    plt.tight_layout()

    fig.savefig(output_dir / 'error_rate.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'error_rate.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: error_rate.png, error_rate.svg")


def create_real_world_impact_chart(results: dict, output_dir: Path):
    """Create a chart showing real-world impact of the benchmark differences."""
    if not MATPLOTLIB_AVAILABLE:
        return

    # Extract data
    gateway_data = {}
    for name, data in results.items():
        if name == 'system_info':
            continue
        if isinstance(data, dict) and 'metrics' in data:
            metrics = data['metrics']
            gateway_key = get_gateway_key(name)
            if gateway_key:
                rps = metrics.get('throughput', {}).get('rps', 0)
                p95_ms = metrics.get('latency', {}).get('p95_ms', 0)
                gateway_data[gateway_key] = {
                    'rps': rps,
                    'p95_ms': p95_ms,
                    'name': GATEWAY_NAMES.get(gateway_key, gateway_key).replace('\n', ' '),
                }

    if len(gateway_data) < 2:
        print("Not enough gateway data for real-world impact chart")
        return

    # Sort by RPS
    sorted_gateways = sorted(gateway_data.keys(), key=lambda k: gateway_data[k]['rps'], reverse=True)

    fig, axes = plt.subplots(2, 2, figsize=(14, 10))

    # --- Chart 1: Requests handled in 1 hour ---
    ax1 = axes[0, 0]
    x = range(len(sorted_gateways))
    requests_per_hour = [gateway_data[g]['rps'] * 3600 for g in sorted_gateways]
    colors = [COLORS.get(g, '#6b7280') for g in sorted_gateways]
    display_names = [gateway_data[g]['name'] for g in sorted_gateways]

    bars = ax1.bar(x, [r / 1_000_000 for r in requests_per_hour], color=colors, edgecolor='white')
    for bar, val in zip(bars, requests_per_hour):
        ax1.annotate(f'{val/1_000_000:.1f}M',
                    xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 3), textcoords="offset points",
                    ha='center', va='bottom', fontsize=11, fontweight='bold')

    ax1.set_ylabel('Million Requests', fontsize=12)
    ax1.set_title('Requests Handled in 1 Hour', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(display_names, fontsize=10)
    ax1.grid(axis='y', alpha=0.3)
    # Add "Higher is better" annotation with green background box
    ax1.annotate('↑ HIGHER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    # --- Chart 2: User experience (latency perception) ---
    ax2 = axes[0, 1]
    latencies = [gateway_data[g]['p95_ms'] for g in sorted_gateways]

    # Create horizontal bars for latency perception
    latency_categories = []
    for lat in latencies:
        if lat < 1:
            latency_categories.append(('Instant', '#22c55e'))  # Green
        elif lat < 10:
            latency_categories.append(('Very Fast', '#84cc16'))  # Light green
        elif lat < 50:
            latency_categories.append(('Fast', '#eab308'))  # Yellow
        elif lat < 200:
            latency_categories.append(('Noticeable', '#f97316'))  # Orange
        else:
            latency_categories.append(('Slow', '#ef4444'))  # Red

    bar_colors = [c[1] for c in latency_categories]
    bars = ax2.barh(range(len(sorted_gateways)), latencies, color=bar_colors, edgecolor='white')

    for i, (bar, lat, cat) in enumerate(zip(bars, latencies, latency_categories)):
        label = f'{lat:.1f}ms ({cat[0]})' if lat < 100 else f'{lat:.0f}ms ({cat[0]})'
        ax2.annotate(label,
                    xy=(bar.get_width(), bar.get_y() + bar.get_height()/2),
                    xytext=(5, 0), textcoords="offset points",
                    ha='left', va='center', fontsize=10, fontweight='bold')

    ax2.set_xlabel('p95 Latency (ms)', fontsize=12)
    ax2.set_title('User Experience (Latency Perception)', fontsize=14, fontweight='bold')
    ax2.set_yticks(range(len(sorted_gateways)))
    ax2.set_yticklabels([gateway_data[g]['name'] for g in sorted_gateways], fontsize=10)
    ax2.set_xscale('log')
    ax2.grid(axis='x', alpha=0.3)
    # Add "Lower is better" annotation with red background box
    ax2.annotate('← SHORTER BAR = BETTER', xy=(0.98, 0.02), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='bottom', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#ef4444', edgecolor='none'))

    # --- Chart 3: Head-to-head comparison (clearer than multipliers) ---
    ax3 = axes[1, 0]

    # Create a simple comparison: How many X can handle what Y handles
    # Use the slowest as baseline
    slowest_rps = min(gateway_data[g]['rps'] for g in sorted_gateways)
    fastest_latency = min(gateway_data[g]['p95_ms'] for g in sorted_gateways if gateway_data[g]['p95_ms'] > 0)

    # Bar chart showing "handles X times more requests than slowest"
    throughput_advantage = [gateway_data[g]['rps'] / slowest_rps for g in sorted_gateways]

    bars = ax3.bar(x, throughput_advantage, color=colors, edgecolor='white')

    for bar, val, g in zip(bars, throughput_advantage, sorted_gateways):
        if val > 1.1:  # Only annotate if significant advantage
            ax3.annotate(f'{val:.1f}x',
                        xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                        xytext=(0, 3), textcoords="offset points",
                        ha='center', va='bottom', fontsize=11, fontweight='bold')
        else:
            ax3.annotate('baseline',
                        xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                        xytext=(0, 3), textcoords="offset points",
                        ha='center', va='bottom', fontsize=9, color='#666')

    ax3.set_ylabel('Throughput Multiplier', fontsize=12)
    ax3.set_title('Throughput vs Slowest Gateway', fontsize=14, fontweight='bold')
    ax3.set_xticks(x)
    ax3.set_xticklabels(display_names, fontsize=10)
    ax3.grid(axis='y', alpha=0.3)
    ax3.axhline(y=1, color='#666', linestyle='--', alpha=0.5, linewidth=1)
    # Add explanation
    ax3.annotate('↑ HIGHER = BETTER\n(handles more requests)', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=9, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    # --- Chart 4: Latency comparison (how much slower than fastest) ---
    ax4 = axes[1, 1]

    latency_slowdown = [gateway_data[g]['p95_ms'] / fastest_latency for g in sorted_gateways]

    # Color bars based on how much slower (green=fast, red=slow)
    latency_colors = []
    for slowdown in latency_slowdown:
        if slowdown < 1.5:
            latency_colors.append('#22c55e')  # Green - excellent
        elif slowdown < 5:
            latency_colors.append('#84cc16')  # Light green - good
        elif slowdown < 50:
            latency_colors.append('#f97316')  # Orange - noticeable
        else:
            latency_colors.append('#ef4444')  # Red - slow

    bars = ax4.bar(x, latency_slowdown, color=latency_colors, edgecolor='white')

    for bar, val, g in zip(bars, latency_slowdown, sorted_gateways):
        lat_ms = gateway_data[g]['p95_ms']
        if val < 2:
            label = f'{lat_ms:.2f}ms\n(fastest)' if val == 1 else f'{lat_ms:.2f}ms\n({val:.1f}x)'
        else:
            label = f'{lat_ms:.0f}ms\n({val:.0f}x slower)'
        ax4.annotate(label,
                    xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 3), textcoords="offset points",
                    ha='center', va='bottom', fontsize=9, fontweight='bold')

    ax4.set_ylabel('Latency Multiplier (vs Fastest)', fontsize=12)
    ax4.set_title('Latency vs Fastest Gateway', fontsize=14, fontweight='bold')
    ax4.set_xticks(x)
    ax4.set_xticklabels(display_names, fontsize=10)
    ax4.set_yscale('log')
    ax4.grid(axis='y', alpha=0.3)
    ax4.axhline(y=1, color='#22c55e', linestyle='-', alpha=0.7, linewidth=2)
    # Add explanation
    ax4.annotate('↓ LOWER = BETTER\n(faster response)', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=9, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#ef4444', edgecolor='none'))

    plt.suptitle('Real-World Impact: Gateway Performance Comparison', fontsize=16, fontweight='bold', y=1.02)
    plt.tight_layout()

    fig.savefig(output_dir / 'real_world_impact.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'real_world_impact.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: real_world_impact.png, real_world_impact.svg")


def create_stepwise_chart(results: dict, output_dir: Path):
    """
    Create stepwise max RPS chart - now creates a HEADLINE comparison chart
    since we have aggregate data (per-step k6 metrics weren't available).

    This creates a clean 2-panel comparison:
    - Left: RPS comparison (bar chart)
    - Right: Latency comparison (bar chart with log scale for LiteLLM)
    """
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find stepwise results
    # Use filename (name) as key, not the 'target' field inside JSON
    # This allows stepwise_vidai_layer1, stepwise_vidai_layer2, etc. to be distinct
    stepwise_results = {}
    for name, data in results.items():
        if name.startswith('stepwise_') and isinstance(data, dict):
            # Extract key from filename, not JSON target field
            key = name.replace('stepwise_', '')
            # Skip baseline for cleaner comparison
            if key != 'baseline':
                stepwise_results[key] = data

    if not stepwise_results:
        print("No stepwise results found for chart")
        return

    # Sort by RPS (highest first)
    sorted_gateways = sorted(
        stepwise_results.keys(),
        key=lambda g: stepwise_results[g].get('successful_rps', 0),
        reverse=True
    )

    # Create figure with 2 panels
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 6))

    x = range(len(sorted_gateways))
    colors = [COLORS.get(g, '#6b7280') for g in sorted_gateways]
    display_names = [GATEWAY_SHORT_NAMES.get(g, g) for g in sorted_gateways]

    # --- LEFT: RPS Comparison ---
    rps_values = [stepwise_results[g].get('successful_rps', 0) for g in sorted_gateways]
    error_rates = [stepwise_results[g].get('error_rate', 0) * 100 for g in sorted_gateways]

    bars1 = ax1.bar(x, rps_values, color=colors, edgecolor='white', linewidth=2)

    # Add value labels with error rate
    for bar, rps, err, gateway in zip(bars1, rps_values, error_rates, sorted_gateways):
        # Color based on error rate
        label_color = '#22c55e' if err < 1 else ('#f59e0b' if err < 5 else '#ef4444')
        err_text = f'\n({err:.1f}% err)' if err > 0.1 else '\n(0% err)'

        ax1.annotate(f'{rps:,.0f}{err_text}',
                    xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                    xytext=(0, 5), textcoords="offset points",
                    ha='center', va='bottom', fontsize=11, fontweight='bold',
                    color=label_color)

    ax1.set_ylabel('Requests per Second', fontsize=12, fontweight='bold')
    ax1.set_title('Throughput Comparison\n(Higher = Better)', fontsize=14, fontweight='bold')
    ax1.set_xticks(x)
    ax1.set_xticklabels(display_names, fontsize=11, fontweight='bold')
    ax1.grid(axis='y', alpha=0.3)
    ax1.set_ylim(0, max(rps_values) * 1.25)

    # Add "HIGHER = BETTER" badge
    ax1.annotate('↑ HIGHER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#22c55e', edgecolor='none'))

    # --- RIGHT: Latency Comparison (LOG SCALE for LiteLLM) ---
    p95_values = [stepwise_results[g].get('latency', {}).get('p95_ms', 0) for g in sorted_gateways]

    # Use log scale if there's a big difference (LiteLLM at 24s vs others at <100ms)
    max_latency = max(p95_values) if p95_values else 1
    min_latency = min(p95_values) if p95_values else 1
    use_log_scale = max_latency > min_latency * 100  # 100x difference

    bars2 = ax2.bar(x, p95_values, color=colors, edgecolor='white', linewidth=2)

    # Add value labels
    for bar, p95, gateway in zip(bars2, p95_values, sorted_gateways):
        # Format based on magnitude
        if p95 >= 1000:
            label = f'{p95/1000:.1f}s'
        else:
            label = f'{p95:.1f}ms'

        # Color: green if <50ms, yellow if <100ms, red otherwise
        label_color = '#22c55e' if p95 < 50 else ('#f59e0b' if p95 < 100 else '#ef4444')

        y_pos = bar.get_height()
        ax2.annotate(label,
                    xy=(bar.get_x() + bar.get_width()/2, y_pos),
                    xytext=(0, 5), textcoords="offset points",
                    ha='center', va='bottom', fontsize=11, fontweight='bold',
                    color=label_color)

    if use_log_scale:
        ax2.set_yscale('log')
        ax2.set_ylabel('p95 Latency (ms) - LOG SCALE', fontsize=12, fontweight='bold')
    else:
        ax2.set_ylabel('p95 Latency (ms)', fontsize=12, fontweight='bold')

    ax2.set_title('Latency Comparison\n(Lower = Better)', fontsize=14, fontweight='bold')
    ax2.set_xticks(x)
    ax2.set_xticklabels(display_names, fontsize=11, fontweight='bold')
    ax2.grid(axis='y', alpha=0.3)

    # Add 50ms threshold line
    ax2.axhline(y=50, color='#f59e0b', linestyle='--', alpha=0.7, linewidth=2, label='50ms threshold')

    # Add "LOWER = BETTER" badge
    ax2.annotate('↓ LOWER = BETTER', xy=(0.98, 0.98), xycoords='axes fraction',
                fontsize=10, color='white', ha='right', va='top', fontweight='bold',
                bbox=dict(boxstyle='round,pad=0.3', facecolor='#ef4444', edgecolor='none'))

    plt.suptitle('API Gateway Performance Comparison\nMax RPS Test (10,000 target RPS)',
                 fontsize=16, fontweight='bold', y=1.02)
    plt.tight_layout()

    fig.savefig(output_dir / 'gateway_comparison.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'gateway_comparison.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: gateway_comparison.png, gateway_comparison.svg")


def create_stepwise_comparison_chart(results: dict, output_dir: Path):
    """
    Create a HEADLINE chart showing the key comparison metrics.

    This creates a single compelling chart for blog posts:
    - Bar chart showing RPS with latency overlay
    - Clear winner highlighting
    """
    if not MATPLOTLIB_AVAILABLE:
        return

    # Extract data from stepwise results
    # Use filename (name) as key to distinguish layers
    comparison_data = {}
    for name, data in results.items():
        if name.startswith('stepwise_') and isinstance(data, dict):
            # Extract key from filename, not JSON target field
            key = name.replace('stepwise_', '')
            # Skip baseline
            if key == 'baseline':
                continue
            comparison_data[key] = {
                'rps': data.get('successful_rps', data.get('rps', 0)),
                'p95_ms': data.get('latency', {}).get('p95_ms', 0),
                'error_rate': data.get('error_rate', 0),
                'headline': data.get('headline', ''),
            }

    if not comparison_data:
        print("No stepwise comparison data found")
        return

    # Sort by RPS (highest first)
    sorted_gateways = sorted(comparison_data.keys(),
                             key=lambda g: comparison_data[g]['rps'] or 0,
                             reverse=True)

    # Single figure - THE HEADLINE CHART
    fig, ax = plt.subplots(figsize=(12, 7))

    x = range(len(sorted_gateways))
    colors = [COLORS.get(g, '#6b7280') for g in sorted_gateways]
    display_names = [GATEWAY_SHORT_NAMES.get(g, g) for g in sorted_gateways]
    rps_values = [comparison_data[g]['rps'] for g in sorted_gateways]
    p95_values = [comparison_data[g]['p95_ms'] for g in sorted_gateways]
    error_rates = [comparison_data[g]['error_rate'] * 100 for g in sorted_gateways]

    # Create bars
    bars = ax.bar(x, rps_values, color=colors, edgecolor='white', linewidth=2)

    # Highlight the winner (first bar since sorted by RPS)
    bars[0].set_edgecolor('#fbbf24')
    bars[0].set_linewidth(4)

    # Add value labels with latency
    for i, (bar, rps, p95, err, gateway) in enumerate(zip(bars, rps_values, p95_values, error_rates, sorted_gateways)):
        # Format latency
        if p95 >= 1000:
            latency_str = f'{p95/1000:.1f}s'
        else:
            latency_str = f'{p95:.0f}ms'

        # Main label
        if err > 0.1:
            label = f'{rps:,.0f} RPS\n{latency_str} p95\n({err:.1f}% err)'
        else:
            label = f'{rps:,.0f} RPS\n{latency_str} p95'

        # Color based on latency
        label_color = '#22c55e' if p95 < 50 else ('#f59e0b' if p95 < 100 else '#ef4444')

        ax.annotate(label,
                   xy=(bar.get_x() + bar.get_width()/2, bar.get_height()),
                   xytext=(0, 8), textcoords="offset points",
                   ha='center', va='bottom', fontsize=12, fontweight='bold',
                   color=label_color)

    # Add "WINNER" badge to first bar
    winner_gateway = sorted_gateways[0]
    ax.annotate('⭐ WINNER',
               xy=(bars[0].get_x() + bars[0].get_width()/2, bars[0].get_height() * 0.5),
               ha='center', va='center', fontsize=14, fontweight='bold',
               color='white',
               bbox=dict(boxstyle='round,pad=0.3', facecolor='#fbbf24', edgecolor='none'))

    # Calculate comparisons
    winner_rps = rps_values[0]
    comparisons = []
    for i, (gw, rps) in enumerate(zip(sorted_gateways[1:], rps_values[1:]), 1):
        if rps > 0:
            multiplier = winner_rps / rps
            comparisons.append(f"{GATEWAY_SHORT_NAMES.get(winner_gateway, winner_gateway)} is {multiplier:.0f}x faster than {GATEWAY_SHORT_NAMES.get(gw, gw)}")

    ax.set_ylabel('Requests per Second', fontsize=14, fontweight='bold')
    ax.set_xlabel('API Gateway', fontsize=14, fontweight='bold')
    ax.set_title('API Gateway Benchmark: Throughput @ 10,000 Target RPS\n(Higher = Better)',
                fontsize=16, fontweight='bold')
    ax.set_xticks(x)
    ax.set_xticklabels(display_names, fontsize=13, fontweight='bold')
    ax.grid(axis='y', alpha=0.3)
    ax.set_ylim(0, max(rps_values) * 1.35)

    # Add comparison text box
    if comparisons:
        comparison_text = '\n'.join(comparisons[:3])  # Top 3 comparisons
        ax.annotate(comparison_text,
                   xy=(0.98, 0.02), xycoords='axes fraction',
                   fontsize=10, ha='right', va='bottom',
                   bbox=dict(boxstyle='round,pad=0.5', facecolor='white',
                            edgecolor='#d1d5db', alpha=0.95))

    plt.tight_layout()

    fig.savefig(output_dir / 'headline_comparison.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'headline_comparison.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: headline_comparison.png, headline_comparison.svg")


def create_stepwise_line_chart(results: dict, output_dir: Path):
    """
    Create LINE GRAPH showing how latency and errors increase as RPS increases.

    This is the key chart showing:
    - X-axis: Target RPS (500, 1000, 2000, 3000, etc.)
    - Y-axis 1: p95 Latency (ms)
    - Y-axis 2: Error Rate (%)

    Each gateway gets its own line, showing where it breaks down.
    """
    if not MATPLOTLIB_AVAILABLE:
        return

    # Find stepwise results with per-step data
    # Use filename (name) as key to distinguish layers
    gateways_with_steps = {}
    for name, data in results.items():
        if name.startswith('stepwise_') and isinstance(data, dict):
            # Extract key from filename, not JSON target field
            key = name.replace('stepwise_', '')
            steps = data.get('steps', [])

            # Skip if no per-step data or only 1 step (aggregate data)
            if len(steps) > 1:
                # Use key for display name lookup, fallback to JSON target_name
                display_name = GATEWAY_NAMES.get(key, data.get('target_name', key)).replace('\n', ' ')
                gateways_with_steps[key] = {
                    'name': display_name,
                    'steps': sorted(steps, key=lambda s: s.get('target_rps', 0))
                }

    if not gateways_with_steps:
        print("  No per-step data available for line chart (requires re-running benchmarks)")
        print("  To generate per-step data, run: ./run_benchmark.sh max-rps")
        return

    # Create figure with dual Y-axes
    fig, ax1 = plt.subplots(figsize=(14, 8))
    ax2 = ax1.twinx()

    # Line styles for different gateways
    line_styles = ['-', '--', '-.', ':']
    markers = ['o', 's', '^', 'D', 'v', 'p', 'h']

    # Plot each gateway's data
    legend_handles = []

    for i, (gateway, gw_data) in enumerate(gateways_with_steps.items()):
        steps = gw_data['steps']
        name = gw_data['name']
        color = COLORS.get(gateway, f'C{i}')
        linestyle = line_styles[i % len(line_styles)]
        marker = markers[i % len(markers)]

        # Extract data points
        rps_values = [s.get('target_rps', 0) for s in steps]
        p95_values = [s.get('p95_ms', 0) for s in steps]
        error_rates = [s.get('error_rate', 0) * 100 for s in steps]

        # Plot latency line (left y-axis)
        line1, = ax1.plot(rps_values, p95_values,
                         color=color, linestyle=linestyle, marker=marker,
                         linewidth=2.5, markersize=8, label=f'{name} (latency)')

        # Plot error rate line (right y-axis) - dashed
        line2, = ax2.plot(rps_values, error_rates,
                         color=color, linestyle=':', marker=marker,
                         linewidth=2, markersize=6, alpha=0.7, label=f'{name} (errors)')

        # Mark breaking point (first step with >5% errors)
        for j, (rps, err) in enumerate(zip(rps_values, error_rates)):
            if err > 5 and j > 0:  # First step with >5% errors
                ax1.axvline(x=rps, color=color, linestyle='--', alpha=0.3)
                ax1.annotate(f'{GATEWAY_SHORT_NAMES.get(gateway, gateway)}\nbreaks',
                           xy=(rps, p95_values[j]), xytext=(5, 15),
                           textcoords='offset points', fontsize=8, color=color,
                           alpha=0.8)
                break

        legend_handles.append(mpatches.Patch(color=color, label=name))

    # Configure left y-axis (latency)
    ax1.set_xlabel('Target RPS', fontsize=14, fontweight='bold')
    ax1.set_ylabel('p95 Latency (ms)', fontsize=14, fontweight='bold', color='#2563eb')
    ax1.tick_params(axis='y', labelcolor='#2563eb')
    ax1.set_ylim(bottom=0)

    # Add 50ms threshold line
    ax1.axhline(y=50, color='#f59e0b', linestyle='--', alpha=0.5, linewidth=2, label='50ms threshold')

    # Configure right y-axis (error rate)
    ax2.set_ylabel('Error Rate (%)', fontsize=14, fontweight='bold', color='#dc2626')
    ax2.tick_params(axis='y', labelcolor='#dc2626')
    ax2.set_ylim(0, 100)

    # Add 5% error threshold line
    ax2.axhline(y=5, color='#dc2626', linestyle='--', alpha=0.3, linewidth=1)
    ax2.annotate('5% error threshold', xy=(0.02, 0.06), xycoords='axes fraction',
                fontsize=9, color='#dc2626', alpha=0.7)

    # Title and grid
    plt.title('Gateway Performance Under Increasing Load\n'
              'Solid lines = Latency (left axis) | Dotted lines = Error Rate (right axis)',
              fontsize=16, fontweight='bold', pad=20)
    ax1.grid(True, alpha=0.3)

    # Legend
    ax1.legend(handles=legend_handles, loc='upper left', fontsize=11)

    # X-axis formatting
    ax1.set_xticks(sorted(set(rps for gw in gateways_with_steps.values()
                              for s in gw['steps'] for rps in [s.get('target_rps', 0)])))

    plt.tight_layout()

    fig.savefig(output_dir / 'rps_vs_latency_errors.png', dpi=150, bbox_inches='tight')
    fig.savefig(output_dir / 'rps_vs_latency_errors.svg', bbox_inches='tight')
    plt.close(fig)
    print(f"  Created: rps_vs_latency_errors.png, rps_vs_latency_errors.svg")


def create_summary_report(results: dict, output_dir: Path):
    """Create a text summary of all results."""
    lines = ["# Benchmark Results Summary\n"]

    # System info
    if 'system_info' in results:
        info = results['system_info']
        lines.append("## System Information\n")
        if 'cpu' in info:
            lines.append(f"- CPU: {info['cpu'].get('model', 'Unknown')}")
            lines.append(f"- Cores: {info['cpu'].get('cores', 'Unknown')}")
        if 'memory' in info:
            lines.append(f"- Memory: {info['memory'].get('total_gb', 'Unknown')} GB")
        if 'os' in info:
            lines.append(f"- OS: {info['os'].get('name', 'Unknown')} {info['os'].get('version', '')}")
        lines.append("")

    # Results table
    lines.append("## Results\n")
    lines.append("| Test | RPS | p95 (ms) | p99 (ms) | Error Rate |")
    lines.append("|------|-----|----------|----------|------------|")

    for name, data in sorted(results.items()):
        if name == 'system_info':
            continue
        if isinstance(data, dict) and 'metrics' in data:
            metrics = data['metrics']
            rps = metrics.get('throughput', {}).get('rps', 0)
            p95 = metrics.get('latency', {}).get('p95_ms', 0)
            p99 = metrics.get('latency', {}).get('p99_ms', 0)
            err = metrics.get('errors', {}).get('actual_rate', 0) * 100
            lines.append(f"| {name} | {rps:,.0f} | {p95:.2f} | {p99:.2f} | {err:.2f}% |")

    lines.append("")

    # Write summary
    (output_dir / 'SUMMARY.md').write_text('\n'.join(lines))
    print(f"  Created: SUMMARY.md")


def main():
    if len(sys.argv) < 2:
        print("Usage: python generate_blog_charts.py <results_dir>")
        print("Example: python generate_blog_charts.py results/20240108_120000")
        sys.exit(1)

    results_dir = Path(sys.argv[1])
    if not results_dir.exists():
        print(f"Error: Results directory not found: {results_dir}")
        sys.exit(1)

    print(f"Loading results from: {results_dir}")
    results = load_json_results(results_dir)

    if not results:
        print("No results found!")
        sys.exit(1)

    print(f"Found {len(results)} result files")

    # Create charts directory
    charts_dir = results_dir / 'charts'
    charts_dir.mkdir(exist_ok=True)

    print("\nGenerating charts...")

    if MATPLOTLIB_AVAILABLE:
        create_throughput_chart(results, charts_dir)
        create_latency_chart(results, charts_dir)
        create_error_rate_chart(results, charts_dir)
        create_real_world_impact_chart(results, charts_dir)
        create_stepwise_chart(results, charts_dir)
        create_stepwise_comparison_chart(results, charts_dir)
        create_stepwise_line_chart(results, charts_dir)  # Line graph showing RPS vs latency/errors
    else:
        print("  Skipping charts (matplotlib not available)")

    create_summary_report(results, charts_dir)

    print(f"\nDone! Charts saved to: {charts_dir}")


if __name__ == '__main__':
    main()
