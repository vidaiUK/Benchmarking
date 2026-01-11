#!/bin/bash
# setup.sh - Install dependencies and prepare benchmark environment
# Run this once before running benchmarks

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
BLUE='\033[0;34m'
NC='\033[0m'

echo "=============================================="
echo "  VidaiServer Benchmark Suite Setup"
echo "=============================================="
echo ""

# Step 1: Validate prerequisites first
echo -e "${BLUE}Step 1: Validating prerequisites...${NC}"
if [ -f "$SCRIPT_DIR/validate_prerequisites.sh" ]; then
    "$SCRIPT_DIR/validate_prerequisites.sh" || {
        echo -e "${RED}Prerequisites validation failed. Fix issues above before continuing.${NC}"
        exit 1
    }
else
    echo -e "${YELLOW}Warning: validate_prerequisites.sh not found, skipping validation${NC}"
fi

echo ""
echo -e "${BLUE}Step 2: Installing system dependencies...${NC}"

# Detect OS
if [[ "$OSTYPE" == "darwin"* ]]; then
    echo "Detected: macOS"

    # Check for Homebrew
    if ! command -v brew &> /dev/null; then
        echo -e "${YELLOW}Homebrew not found. Install from https://brew.sh${NC}"
    fi

    # Install k6 if not present
    if ! command -v k6 &> /dev/null; then
        echo "Installing k6..."
        brew install k6
    else
        echo -e "${GREEN}k6 already installed${NC}"
    fi

    # Install jq if not present
    if ! command -v jq &> /dev/null; then
        echo "Installing jq..."
        brew install jq
    else
        echo -e "${GREEN}jq already installed${NC}"
    fi

elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
    echo "Detected: Linux"

    # Install k6
    if ! command -v k6 &> /dev/null; then
        echo "Installing k6..."
        sudo gpg -k
        sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
        echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
        sudo apt-get update
        sudo apt-get install k6 -y
    else
        echo -e "${GREEN}k6 already installed${NC}"
    fi

    # Install jq
    if ! command -v jq &> /dev/null; then
        echo "Installing jq..."
        sudo apt-get install jq -y
    else
        echo -e "${GREEN}jq already installed${NC}"
    fi
fi

echo ""
echo -e "${BLUE}Step 3: Pulling Docker images...${NC}"

# Pull required Docker images
docker pull postgres:16-alpine
echo -e "${GREEN}Pulled postgres:16-alpine${NC}"

# Try to pull VidaiMock (may not be public yet)
if docker pull vidaiuk/vidaimock:latest 2>/dev/null; then
    echo -e "${GREEN}Pulled vidaiuk/vidaimock:latest${NC}"
else
    echo -e "${YELLOW}VidaiMock image not available. Will use local binary or build.${NC}"
fi

# Pull LiteLLM
docker pull ghcr.io/berriai/litellm:main-latest
echo -e "${GREEN}Pulled ghcr.io/berriai/litellm:main-latest${NC}"

# Try to pull Bifrost
if docker pull maximhq/bifrost:latest 2>/dev/null; then
    echo -e "${GREEN}Pulled maximhq/bifrost:latest${NC}"
else
    echo -e "${YELLOW}Bifrost image not available. Competitor comparison may be limited.${NC}"
fi

echo ""
echo -e "${BLUE}Step 4: Creating directories...${NC}"

mkdir -p "$ROOT_DIR/data"
mkdir -p "$ROOT_DIR/results"
mkdir -p "$ROOT_DIR/charts"
mkdir -p "$ROOT_DIR/logs"

echo -e "${GREEN}Created directories: data, results, charts, logs${NC}"

echo ""
echo -e "${BLUE}Step 5: Collecting system info...${NC}"

# Collect system info
if [ -f "$SCRIPT_DIR/collect_system_info.sh" ]; then
    "$SCRIPT_DIR/collect_system_info.sh" > "$ROOT_DIR/results/system_info.json" 2>/dev/null || true
    echo -e "${GREEN}System info saved to results/system_info.json${NC}"
fi

echo ""
echo "=============================================="
echo -e "${GREEN}Setup complete!${NC}"
echo "=============================================="
echo ""
echo "Next steps:"
echo "  1. Configure environment: source configs/env/enterprise.env"
echo "  2. Run preflight check:   ./scripts/preflight.sh"
echo "  3. Run benchmarks:        ./run_benchmark.sh full"
echo ""
