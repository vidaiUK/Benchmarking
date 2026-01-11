#!/bin/bash
# cleanup_between_tests.sh - Reset databases and volumes between test runs
# CRITICAL: Run this between layered tests to ensure clean state

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$SCRIPT_DIR")"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Docker Compose command (v2 uses 'docker compose', v1 uses 'docker-compose')
if docker compose version &> /dev/null; then
    DOCKER_COMPOSE="docker compose"
elif docker-compose version &> /dev/null; then
    DOCKER_COMPOSE="docker-compose"
else
    DOCKER_COMPOSE="docker compose"  # Default, will fail gracefully
fi

echo "=============================================="
echo "  Cleaning up between tests..."
echo "=============================================="

# 1. Stop VidaiServer if running
echo -n "Stopping VidaiServer... "
pkill -f vidai_server 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# 2. Reset SQLite databases
echo -n "Resetting SQLite databases... "
rm -f "$ROOT_DIR/data/vidai*.db"* 2>/dev/null || true
rm -f "$ROOT_DIR/../data/vidai*.db"* 2>/dev/null || true
rm -f ./data/vidai*.db* 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# 3. Reset PostgreSQL (if using Docker)
echo -n "Resetting PostgreSQL volume... "
if docker ps -q -f name=postgres-benchmark &> /dev/null; then
    docker stop postgres-benchmark &> /dev/null || true
    docker rm postgres-benchmark &> /dev/null || true
fi
docker volume rm benchmark_postgres_data 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# 4. Clean Docker compose volumes
echo -n "Cleaning Docker compose volumes... "
cd "$ROOT_DIR"
$DOCKER_COMPOSE down -v 2>/dev/null || true
echo -e "${GREEN}done${NC}"

# 5. Clear any cached connections (5 seconds for proper cleanup)
echo -n "Waiting for connections to clear (5s)... "
sleep 5
echo -e "${GREEN}done${NC}"

# 6. Verify cleanup
echo ""
echo "Verification:"
echo -n "  SQLite files: "
if ls ./data/vidai*.db* 2>/dev/null || ls "$ROOT_DIR/data/vidai*.db"* 2>/dev/null; then
    echo -e "${YELLOW}warning - some files remain${NC}"
else
    echo -e "${GREEN}clean${NC}"
fi

echo -n "  VidaiServer process: "
if pgrep -f vidai_server &> /dev/null; then
    echo -e "${RED}still running!${NC}"
else
    echo -e "${GREEN}not running${NC}"
fi

echo -n "  PostgreSQL container: "
if docker ps -q -f name=postgres-benchmark &> /dev/null; then
    echo -e "${RED}still running!${NC}"
else
    echo -e "${GREEN}not running${NC}"
fi

echo ""
echo -e "${GREEN}Cleanup complete. Ready for next test.${NC}"
