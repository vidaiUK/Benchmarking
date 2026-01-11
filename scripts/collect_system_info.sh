#!/bin/bash
# collect_system_info.sh - Collect system information for benchmark context
# Output is JSON for easy processing

# Get CPU info
if [[ "$OSTYPE" == "darwin"* ]]; then
    CPU_MODEL=$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo "Unknown")
    CPU_CORES=$(sysctl -n hw.ncpu 2>/dev/null || echo "Unknown")
    CPU_THREADS=$CPU_CORES
    MEM_TOTAL_GB=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 / 1024 / 1024 ))
    OS_NAME="macOS"
    OS_VERSION=$(sw_vers -productVersion 2>/dev/null || echo "Unknown")
else
    CPU_MODEL=$(grep -m1 "model name" /proc/cpuinfo 2>/dev/null | cut -d: -f2 | xargs || echo "Unknown")
    CPU_CORES=$(grep -c "processor" /proc/cpuinfo 2>/dev/null || echo "Unknown")
    CPU_THREADS=$CPU_CORES
    MEM_TOTAL_GB=$(( $(grep MemTotal /proc/meminfo 2>/dev/null | awk '{print $2}' || echo 0) / 1024 / 1024 ))
    OS_NAME=$(cat /etc/os-release 2>/dev/null | grep "^NAME=" | cut -d= -f2 | tr -d '"' || echo "Linux")
    OS_VERSION=$(cat /etc/os-release 2>/dev/null | grep "^VERSION_ID=" | cut -d= -f2 | tr -d '"' || echo "Unknown")
fi

# Get Docker version
DOCKER_VERSION=$(docker --version 2>/dev/null | awk '{print $3}' | tr -d ',' || echo "Not installed")

# Get k6 version
K6_VERSION=$(k6 version 2>/dev/null | head -1 || echo "Not installed")

# Output JSON
cat <<EOF
{
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "cpu": {
    "model": "$CPU_MODEL",
    "cores": "$CPU_CORES",
    "threads": "$CPU_THREADS"
  },
  "memory": {
    "total_gb": $MEM_TOTAL_GB
  },
  "os": {
    "name": "$OS_NAME",
    "version": "$OS_VERSION"
  },
  "tools": {
    "docker": "$DOCKER_VERSION",
    "k6": "$K6_VERSION"
  }
}
EOF
