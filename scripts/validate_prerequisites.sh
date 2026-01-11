#!/bin/bash
# validate_prerequisites.sh - Validates all prerequisites before benchmark runs
# EXIT IMMEDIATELY if any requirement fails - no partial runs allowed

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo "=============================================="
echo "  VidaiServer Benchmark Prerequisites Check"
echo "=============================================="
echo ""

ERRORS=0

# Function to check and report
check() {
    local name="$1"
    local status="$2"
    local message="$3"

    if [ "$status" -eq 0 ]; then
        echo -e "${GREEN}[PASS]${NC} $name"
    else
        echo -e "${RED}[FAIL]${NC} $name: $message"
        ERRORS=$((ERRORS + 1))
    fi
}

# 1. Check Enterprise License Key
echo "Checking environment variables..."
if [ -z "$VIDAI_LICENSE_KEY" ]; then
    check "VIDAI_LICENSE_KEY" 1 "Not set. Run: source configs/env/enterprise.env"
else
    # Validate license key format (base64.signature format)
    if [[ "$VIDAI_LICENSE_KEY" == *"."* ]]; then
        check "VIDAI_LICENSE_KEY" 0 ""
    else
        check "VIDAI_LICENSE_KEY" 1 "Invalid format (expected base64.signature)"
    fi
fi

# 2. Check Admin API Key
if [ -z "$VIDAI_ADMIN_KEY" ]; then
    check "VIDAI_ADMIN_KEY" 1 "Not set. Run: source configs/env/admin.env"
else
    check "VIDAI_ADMIN_KEY" 0 ""
fi

echo ""
echo "Checking required tools..."

# 3. Check Docker
if command -v docker &> /dev/null; then
    if docker info &> /dev/null; then
        check "Docker" 0 ""
    else
        check "Docker" 1 "Docker daemon not running"
    fi
else
    check "Docker" 1 "Not installed. Install Docker first."
fi

# 4. Check k6
if command -v k6 &> /dev/null; then
    K6_VERSION=$(k6 version 2>/dev/null | head -1)
    check "k6" 0 "$K6_VERSION"
else
    check "k6" 1 "Not installed. Run: brew install k6 (macOS) or apt install k6 (Linux)"
fi

# 5. Check curl
if command -v curl &> /dev/null; then
    check "curl" 0 ""
else
    check "curl" 1 "Not installed"
fi

# 6. Check jq
if command -v jq &> /dev/null; then
    check "jq" 0 ""
else
    check "jq" 1 "Not installed. Run: brew install jq (macOS) or apt install jq (Linux)"
fi

echo ""
echo "Checking ports availability..."

# 7. Check required ports
# Use lsof on Mac, ss or netstat on Linux
check_port() {
    local port=$1
    if command -v lsof &> /dev/null; then
        lsof -i :$port &> /dev/null
    elif command -v ss &> /dev/null; then
        ss -tuln | grep -q ":$port "
    elif command -v netstat &> /dev/null; then
        netstat -tuln | grep -q ":$port "
    else
        return 1  # Can't check, assume free
    fi
}

get_port_process() {
    local port=$1
    if command -v lsof &> /dev/null; then
        lsof -i :$port 2>/dev/null | tail -1 | awk '{print $1}'
    elif command -v ss &> /dev/null; then
        ss -tulnp 2>/dev/null | grep ":$port " | awk '{print $NF}' | head -1
    else
        echo "unknown"
    fi
}

PORTS=(3000 4000 8080 8100 5433 8787)
for PORT in "${PORTS[@]}"; do
    if check_port $PORT; then
        PROCESS=$(get_port_process $PORT)
        check "Port $PORT" 1 "In use by $PROCESS"
    else
        check "Port $PORT" 0 ""
    fi
done

echo ""
echo "Checking VidaiServer binary..."

# 8. Check VidaiServer binary exists (check multiple locations)
if [ -f "$ROOT_DIR/bin/vidai_server" ]; then
    check "VidaiServer binary" 0 "(in bin/vidai_server)"
elif [ -f "$ROOT_DIR/bin/vidai_server_darwin" ] && [[ "$OSTYPE" == "darwin"* ]]; then
    check "VidaiServer binary" 0 "(in bin/vidai_server_darwin)"
    # Create symlink for convenience
    ln -sf "$ROOT_DIR/bin/vidai_server_darwin" "$ROOT_DIR/bin/vidai_server" 2>/dev/null || true
elif [ -f "$ROOT_DIR/bin/vidai_server_linux" ] && [[ "$OSTYPE" == "linux-gnu"* ]]; then
    check "VidaiServer binary" 0 "(in bin/vidai_server_linux)"
    # Create symlink for convenience
    ln -sf "$ROOT_DIR/bin/vidai_server_linux" "$ROOT_DIR/bin/vidai_server" 2>/dev/null || true
elif [ -f "$ROOT_DIR/vidai_server" ]; then
    check "VidaiServer binary" 0 ""
elif [ -f "../../target/release/vidai_server" ]; then
    check "VidaiServer binary" 0 "(in ../../target/release/)"
else
    check "VidaiServer binary" 1 "Not found. Copy to bin/ or build with: cargo build --release --features enterprise"
fi

echo ""
echo "=============================================="

if [ $ERRORS -gt 0 ]; then
    echo -e "${RED}FAILED: $ERRORS prerequisite(s) not met${NC}"
    echo ""
    echo "Fix the issues above before running benchmarks."
    echo "Exiting..."
    exit 1
else
    echo -e "${GREEN}ALL PREREQUISITES MET${NC}"
    echo ""
    echo "You can now run: ./scripts/preflight.sh"
    exit 0
fi
