#!/bin/bash
# start_services.sh - Start all benchmark services
# Usage:
#   ./scripts/start_services.sh mac                    # Start services on Mac
#   ./scripts/start_services.sh linux                  # Start services on Linux
#   ./scripts/start_services.sh mac competitors        # Start all services including competitors
#   ./scripts/start_services.sh linux competitors      # Start all services including competitors

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Source environment files if they exist
if [ -f "$ROOT_DIR/configs/env/admin.env" ]; then
    source "$ROOT_DIR/configs/env/admin.env"
fi
if [ -f "$ROOT_DIR/configs/env/enterprise.env" ]; then
    source "$ROOT_DIR/configs/env/enterprise.env"
fi

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

# Docker Compose command (v2 uses 'docker compose', v1 uses 'docker-compose')
if docker compose version &> /dev/null; then
    DOCKER_COMPOSE="docker compose"
elif docker-compose version &> /dev/null; then
    DOCKER_COMPOSE="docker-compose"
else
    echo -e "${RED}Error: Neither 'docker compose' nor 'docker-compose' found${NC}"
    echo "Please install Docker Compose: https://docs.docker.com/compose/install/"
    exit 1
fi

# Parse arguments
PLATFORM="${1:-}"
MODE="${2:-base}"

if [ -z "$PLATFORM" ]; then
    echo -e "${RED}Error: Platform required${NC}"
    echo "Usage: ./scripts/start_services.sh <mac|linux> [competitors]"
    exit 1
fi

if [ "$PLATFORM" != "mac" ] && [ "$PLATFORM" != "linux" ]; then
    echo -e "${RED}Error: Platform must be 'mac' or 'linux'${NC}"
    echo "Usage: ./scripts/start_services.sh <mac|linux> [competitors]"
    exit 1
fi

echo "=============================================="
echo "  Starting Benchmark Services ($PLATFORM)"
echo "=============================================="
echo ""

cd "$ROOT_DIR"

# Create logs directory
mkdir -p "$ROOT_DIR/logs"

# Select Docker Compose file based on platform
if [ "$PLATFORM" == "linux" ]; then
    COMPOSE_FILE="docker-compose.linux.yml"
    echo "Using Linux compose file (host networking)"
else
    COMPOSE_FILE="docker-compose.yml"
    echo "Using Mac compose file (bridge networking with host.docker.internal)"
fi
echo ""

# Find VidaiMock binary based on platform
if [ "$PLATFORM" == "mac" ]; then
    VIDAIMOCK_BIN="$ROOT_DIR/bin/vidaimock_darwin/vidaimock"
else
    VIDAIMOCK_BIN="$ROOT_DIR/bin/vidaimock_linux/vidaimock"
fi

# Check binary exists
if [ ! -f "$VIDAIMOCK_BIN" ]; then
    echo -e "${RED}VidaiMock binary not found: $VIDAIMOCK_BIN${NC}"
    exit 1
fi

# Start VidaiMock
echo -n "Starting VidaiMock... "

# Kill any existing VidaiMock processes first
pkill -f vidaimock 2>/dev/null || true
sleep 2  # Give time for process to fully terminate

# Always bind to 0.0.0.0 for Docker compatibility
"$VIDAIMOCK_BIN" --host 0.0.0.0 --port 8100 --config-dir "$ROOT_DIR/configs/vidaimock" > "$ROOT_DIR/logs/vidaimock.log" 2>&1 &
VIDAIMOCK_PID=$!
disown $VIDAIMOCK_PID 2>/dev/null || true  # Detach from shell
echo "$VIDAIMOCK_PID" > "$ROOT_DIR/logs/vidaimock.pid"
sleep 1  # Brief pause before health check
echo -e "${GREEN}done${NC} (PID: $VIDAIMOCK_PID)"

# Start PostgreSQL via Docker
echo -n "Starting PostgreSQL... "
$DOCKER_COMPOSE -f "$COMPOSE_FILE" up -d postgres
echo -e "${GREEN}done${NC}"

# Wait for health checks
echo -n "Waiting for services to be healthy... "
sleep 3

# Check VidaiMock health
for i in {1..30}; do
    if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
        break
    fi
    sleep 1
done

if ! curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${RED}VidaiMock failed to start${NC}"
    if [ -f "$ROOT_DIR/logs/vidaimock.log" ]; then
        tail -20 "$ROOT_DIR/logs/vidaimock.log"
    fi
    exit 1
fi

# Check PostgreSQL health
for i in {1..30}; do
    if docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
        break
    fi
    sleep 1
done

if ! docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
    echo -e "${RED}PostgreSQL failed to start${NC}"
    $DOCKER_COMPOSE -f "$COMPOSE_FILE" logs postgres
    exit 1
fi

echo -e "${GREEN}done${NC}"

# Start competitor services if requested
if [ "$MODE" == "competitors" ]; then
    echo ""
    echo "Starting competitor services (LiteLLM, Bifrost, Portkey)..."

    $DOCKER_COMPOSE -f "$COMPOSE_FILE" --profile competitors up -d litellm bifrost portkey 2>/dev/null || {
        echo -e "${YELLOW}warning${NC}"
        echo "Some competitor services may not have started. Check '$DOCKER_COMPOSE -f $COMPOSE_FILE logs'."
    }
    echo -e "${GREEN}containers started${NC}"

    # Wait for ALL competitor services to be healthy
    echo ""
    echo "Waiting for all competitor services to be healthy..."
    echo "(This may take 60-120 seconds for slower services like LiteLLM)"
    echo ""

    # Track which services are ready
    LITELLM_READY=false
    BIFROST_READY=false
    PORTKEY_READY=false
    MAX_WAIT=120  # 2 minutes max wait

    for i in $(seq 1 $MAX_WAIT); do
        # Check LiteLLM (requires API key for health check when master_key is set)
        if [ "$LITELLM_READY" != "true" ]; then
            if curl -sf http://localhost:4000/health -H "Authorization: Bearer sk-litellm-bench" > /dev/null 2>&1; then
                echo -e "  [${i}s] LiteLLM (4000):  ${GREEN}READY${NC}"
                LITELLM_READY=true
            fi
        fi

        # Check Bifrost
        if [ "$BIFROST_READY" != "true" ]; then
            if curl -sf http://localhost:8080/health > /dev/null 2>&1; then
                echo -e "  [${i}s] Bifrost (8080):  ${GREEN}READY${NC}"
                BIFROST_READY=true
            fi
        fi

        # Check Portkey (uses /public/ endpoint, not /health)
        if [ "$PORTKEY_READY" != "true" ]; then
            if curl -sf http://localhost:8787/public/ > /dev/null 2>&1; then
                echo -e "  [${i}s] Portkey (8787):  ${GREEN}READY${NC}"
                PORTKEY_READY=true
            fi
        fi

        # Check if all services are ready
        if [ "$LITELLM_READY" == "true" ] && [ "$BIFROST_READY" == "true" ] && [ "$PORTKEY_READY" == "true" ]; then
            echo ""
            echo -e "${GREEN}All competitor services are ready!${NC}"
            break
        fi

        # Progress indicator every 10 seconds
        if [ $((i % 10)) -eq 0 ]; then
            echo -n "  [${i}s] Still waiting for: "
            [ "$LITELLM_READY" != "true" ] && echo -n "LiteLLM "
            [ "$BIFROST_READY" != "true" ] && echo -n "Bifrost "
            [ "$PORTKEY_READY" != "true" ] && echo -n "Portkey "
            echo ""
        fi

        sleep 1
    done

    # Final status check after timeout
    echo ""
    if [ "$LITELLM_READY" != "true" ] || [ "$BIFROST_READY" != "true" ] || [ "$PORTKEY_READY" != "true" ]; then
        echo -e "${YELLOW}Warning: Not all services became healthy within ${MAX_WAIT}s${NC}"
        echo "Services not ready:"
        [ "$LITELLM_READY" != "true" ] && echo -e "  - LiteLLM: ${RED}NOT READY${NC} (check: $DOCKER_COMPOSE -f $COMPOSE_FILE logs litellm)"
        [ "$BIFROST_READY" != "true" ] && echo -e "  - Bifrost: ${RED}NOT READY${NC} (check: $DOCKER_COMPOSE -f $COMPOSE_FILE logs bifrost)"
        [ "$PORTKEY_READY" != "true" ] && echo -e "  - Portkey: ${RED}NOT READY${NC} (check: $DOCKER_COMPOSE -f $COMPOSE_FILE logs portkey)"
        echo ""
        echo "You can continue, but benchmarks for unhealthy services may fail."
    fi
fi

echo ""
echo "=============================================="
echo "  Service Status"
echo "=============================================="

echo -n "VidaiMock (8100):  "
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
else
    echo -e "${RED}NOT RUNNING${NC}"
fi

echo -n "PostgreSQL (5433): "
if docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
else
    echo -e "${RED}NOT RUNNING${NC}"
fi

if [ "$MODE" == "competitors" ]; then
    echo -n "LiteLLM (4000):    "
    if curl -sf http://localhost:4000/health -H "Authorization: Bearer sk-litellm-bench" > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}STARTING...${NC}"
    fi

    echo -n "Bifrost (8080):    "
    if curl -sf http://localhost:8080/health > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}NOT CONFIGURED${NC}"
    fi

    echo -n "Portkey (8787):    "
    if curl -sf http://localhost:8787/public/ > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}NOT READY${NC}"
    fi
fi

echo ""

# Start VidaiServer
echo ""
echo "=============================================="
echo "  Starting VidaiServer"
echo "=============================================="

# Find VidaiServer binary
if [ "$PLATFORM" == "mac" ]; then
    VIDAI_BIN="$ROOT_DIR/bin/vidai_server_darwin"
else
    VIDAI_BIN="$ROOT_DIR/bin/vidai_server_linux"
fi

if [ ! -f "$VIDAI_BIN" ]; then
    echo -e "${RED}VidaiServer binary not found: $VIDAI_BIN${NC}"
    exit 1
fi

echo -n "Starting VidaiServer... "
pkill -f vidai_server || true
sleep 1

nohup "$VIDAI_BIN" run --config "$ROOT_DIR/configs/vidai/config.layer1-base.yaml" > "$ROOT_DIR/logs/vidai_server.log" 2>&1 &
VIDAI_PID=$!
echo "$VIDAI_PID" > "$ROOT_DIR/logs/vidai_server.pid"
echo -e "${GREEN}done${NC} (PID: $VIDAI_PID)"

# Wait for VidaiServer to be ready
echo -n "Waiting for VidaiServer to be ready... "
for i in {1..30}; do
    # Try admin health endpoint first, then regular health
    if curl -sf http://localhost:3000/admin/health -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" > /dev/null 2>&1; then
        break
    fi
    # Fallback: try without auth (some configs allow unauthenticated health)
    if curl -sf http://localhost:3000/health > /dev/null 2>&1; then
        break
    fi
    sleep 1
done

if curl -sf http://localhost:3000/admin/health -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" > /dev/null 2>&1; then
    echo -e "${GREEN}done${NC}"
elif curl -sf http://localhost:3000/health > /dev/null 2>&1; then
    echo -e "${GREEN}done${NC}"
else
    echo -e "${YELLOW}VidaiServer started but health check failed${NC}"
    echo "  Check logs: $ROOT_DIR/logs/vidai_server.log"
    tail -10 "$ROOT_DIR/logs/vidai_server.log" 2>/dev/null || true
fi

# Verify test key exists (created from seed config)
echo -n "Verifying test API key... "
if curl -sf -X POST http://localhost:3000/v1/chat/completions \
    -H "Authorization: Bearer sk-test-key" \
    -H "Content-Type: application/json" \
    -d '{"model":"gpt-4","messages":[{"role":"user","content":"test"}]}' > /dev/null 2>&1; then
    echo -e "${GREEN}sk-test-key works${NC}"
else
    echo -e "${YELLOW}Creating test key...${NC}"
    curl -sf -X POST http://localhost:3000/admin/keys \
        -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" \
        -H "Content-Type: application/json" \
        -d '{"key":"sk-test-key","owner":"benchmark","role":"user"}' > /dev/null
    echo -e "${GREEN}done${NC}"
fi

echo ""
echo "=============================================="
echo "  Final Service Status"
echo "=============================================="

echo -n "VidaiMock (8100):   "
if curl -sf http://localhost:8100/health > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
else
    echo -e "${RED}NOT RUNNING${NC}"
fi

echo -n "PostgreSQL (5433):  "
if docker exec benchmark-postgres pg_isready -U postgres > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
else
    echo -e "${RED}NOT RUNNING${NC}"
fi

echo -n "VidaiServer (3000): "
if curl -sf http://localhost:3000/admin/health -H "X-Admin-Secret: $VIDAI_ADMIN_KEY" > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
elif curl -sf http://localhost:3000/health > /dev/null 2>&1; then
    echo -e "${GREEN}RUNNING${NC}"
else
    echo -e "${RED}NOT RUNNING${NC}"
fi

if [ "$MODE" == "competitors" ]; then
    echo -n "LiteLLM (4000):     "
    if curl -sf http://localhost:4000/health -H "Authorization: Bearer sk-litellm-bench" > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}STARTING...${NC}"
    fi

    echo -n "Bifrost (8080):     "
    if curl -sf http://localhost:8080/health > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}NOT CONFIGURED${NC}"
    fi

    echo -n "Portkey (8787):     "
    if curl -sf http://localhost:8787/public/ > /dev/null 2>&1; then
        echo -e "${GREEN}RUNNING${NC}"
    else
        echo -e "${YELLOW}NOT READY${NC}"
    fi
fi

echo ""
echo "Services are ready for benchmarking."
echo ""
echo "Next: Run ./scripts/sanity.sh $PLATFORM to verify all services work correctly."
