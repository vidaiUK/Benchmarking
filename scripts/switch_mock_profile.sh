#!/bin/bash
# Switch VidaiMock to a different error/latency profile
#
# Usage:
#   ./scripts/switch_mock_profile.sh clean      # 0% errors, 0ms latency (default)
#   ./scripts/switch_mock_profile.sh realistic  # 0.5% errors, 50-200ms latency
#   ./scripts/switch_mock_profile.sh degraded   # 5% errors, 100-500ms latency
#   ./scripts/switch_mock_profile.sh chaos      # 10% errors, 0-2000ms latency
#
# This script restarts VidaiMock with the specified profile.
# All gateways connect to VidaiMock at localhost:8100

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

PROFILE="${1:-clean}"
PLATFORM="${2:-mac}"

# Validate profile
if [ ! -f "$ROOT_DIR/configs/vidaimock/$PROFILE.yaml" ]; then
    echo -e "${RED}Error: Unknown profile '$PROFILE'${NC}"
    echo "Available profiles:"
    ls -1 "$ROOT_DIR/configs/vidaimock/"*.yaml 2>/dev/null | xargs -n1 basename | sed 's/.yaml$//' | sed 's/^/  - /'
    exit 1
fi

# Determine VidaiMock binary
if [ "$PLATFORM" = "mac" ]; then
    VIDAIMOCK_BIN="$ROOT_DIR/bin/vidaimock_darwin/vidaimock"
else
    VIDAIMOCK_BIN="$ROOT_DIR/bin/vidaimock_linux/vidaimock"
fi

if [ ! -f "$VIDAIMOCK_BIN" ]; then
    echo -e "${RED}VidaiMock binary not found: $VIDAIMOCK_BIN${NC}"
    echo "Run ./scripts/setup.sh first"
    exit 1
fi

echo -e "${BLUE}Switching VidaiMock to profile: ${YELLOW}$PROFILE${NC}"

# Profile descriptions
case "$PROFILE" in
    clean)
        echo "  -> IDEAL: 0% errors, 0ms latency (pure overhead measurement)"
        ;;
    realistic)
        echo "  -> PRODUCTION: 0.5% errors, 50-200ms latency"
        ;;
    degraded)
        echo "  -> DEGRADED: 5% errors, 100-500ms latency"
        ;;
    chaos)
        echo "  -> CHAOS: 10% errors, 0-2000ms latency"
        ;;
    *)
        echo "  -> Custom profile"
        ;;
esac

# Stop existing VidaiMock
echo -n "Stopping existing VidaiMock... "
pkill -f vidaimock 2>/dev/null || true
sleep 2
echo -e "${GREEN}done${NC}"

# Create logs directory
mkdir -p "$ROOT_DIR/logs"

# Start VidaiMock with the config directory (includes profile + templates)
# VidaiMock will use the profile settings from the yaml files
echo -n "Starting VidaiMock with $PROFILE profile... "
"$VIDAIMOCK_BIN" \
    --host 0.0.0.0 \
    --port 8100 \
    --config-dir "$ROOT_DIR/configs/vidaimock" \
    > "$ROOT_DIR/logs/vidaimock.log" 2>&1 &
VIDAIMOCK_PID=$!
disown $VIDAIMOCK_PID 2>/dev/null || true
echo "$VIDAIMOCK_PID" > "$ROOT_DIR/logs/vidaimock.pid"
sleep 2

# Verify it started
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}done${NC} (PID: $VIDAIMOCK_PID)"
    echo ""
    echo -e "${GREEN}VidaiMock is now running with profile: $PROFILE${NC}"
    echo ""
    echo "Profile settings:"
    grep -E "^[[:space:]]*(error_rate|min_ms|max_ms|jitter):" "$ROOT_DIR/configs/vidaimock/$PROFILE.yaml" 2>/dev/null | sed 's/^/  /' || echo "  (see $ROOT_DIR/configs/vidaimock/$PROFILE.yaml)"
else
    echo -e "${RED}FAILED${NC}"
    echo "Check logs: tail -50 $ROOT_DIR/logs/vidaimock.log"
    exit 1
fi
