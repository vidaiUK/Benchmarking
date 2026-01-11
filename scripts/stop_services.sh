#!/bin/bash
# stop_services.sh - Stop all benchmark services

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors
GREEN='\033[0;32m'
NC='\033[0m'

# Docker Compose command (v2 uses 'docker compose', v1 uses 'docker-compose')
if docker compose version &> /dev/null; then
    DOCKER_COMPOSE="docker compose"
elif docker-compose version &> /dev/null; then
    DOCKER_COMPOSE="docker-compose"
else
    DOCKER_COMPOSE="docker compose"  # Default, will fail gracefully
fi

echo "=============================================="
echo "  Stopping Benchmark Services"
echo "=============================================="
echo ""

cd "$ROOT_DIR"

# Stop VidaiServer
echo -n "Stopping VidaiServer... "
pkill -f vidai_server 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# Stop VidaiMock
echo -n "Stopping VidaiMock... "
pkill -f vidaimock 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# Stop Docker services
echo -n "Stopping Docker services... "
$DOCKER_COMPOSE --profile competitors down 2>/dev/null || $DOCKER_COMPOSE down 2>/dev/null || true
echo -e "${GREEN}done${NC}"

echo ""
echo "All services stopped."
