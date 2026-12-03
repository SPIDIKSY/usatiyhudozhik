#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/SPIDIKSY/usatiyhudozhik.git"
INSTALL_DIR="${INSTALL_DIR:-usatiyhudozhik}"

has_java25() {
  command -v java >/dev/null 2>&1 || return 1
  local major
  major="$(java -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -n1)"
  [ -n "${major:-}" ] && [ "$major" -ge 25 ]
}

has_node22() {
  command -v node >/dev/null 2>&1 || return 1
  local major
  major="$(node -v | sed 's/^v\([0-9]*\).*/\1/')"
  [ -n "${major:-}" ] && [ "$major" -ge 22 ]
}

install_system_deps() {
  local os
  os="$(uname -s)"
  if [ "$os" = "Darwin" ]; then
    command -v brew >/dev/null 2>&1 || { echo "Установи Homebrew: https://brew.sh"; exit 1; }
    command -v git >/dev/null 2>&1 || brew install git
    has_node22 || brew install node
    has_java25 || brew install openjdk@25
    if [ -d "/opt/homebrew/opt/openjdk@25/bin" ]; then
      export PATH="/opt/homebrew/opt/openjdk@25/bin:$PATH"
    elif [ -d "/usr/local/opt/openjdk@25/bin" ]; then
      export PATH="/usr/local/opt/openjdk@25/bin:$PATH"
    fi
    command -v python3 >/dev/null 2>&1 || brew install python@3.12
  elif [ "$os" = "Linux" ]; then
    if command -v apt-get >/dev/null 2>&1; then
      sudo apt-get update
      command -v git >/dev/null 2>&1 || sudo apt-get install -y git curl
      command -v python3 >/dev/null 2>&1 || sudo apt-get install -y python3 python3-venv python3-pip
      sudo apt-get install -y pkg-config libx11-dev libxi-dev libxext-dev libgl1-mesa-dev libglu1-mesa-dev || true
      if ! has_node22; then
        curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
        sudo apt-get install -y nodejs
      fi
      if ! has_java25; then
        sudo apt-get install -y openjdk-25-jdk || {
          echo "Установи Java 25 JDK вручную (например, Adoptium Temurin 25) и перезапусти install.sh"; exit 1;
        }
      fi
    elif command -v pacman >/dev/null 2>&1; then
      command -v git >/dev/null 2>&1 || sudo pacman -Sy --noconfirm git curl
      has_node22 || sudo pacman -Sy --noconfirm nodejs npm
      has_java25 || sudo pacman -Sy --noconfirm jdk-openjdk
      command -v python3 >/dev/null 2>&1 || sudo pacman -Sy --noconfirm python
    fi
  fi
}

install_system_deps

if [ ! -f "mindcraft-ce/package.json" ]; then
  if [ ! -d "$INSTALL_DIR" ]; then
    echo "[STEP] Клонирование $REPO_URL -> $INSTALL_DIR..."
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi
  cd "$INSTALL_DIR"
fi

node scripts/install.mjs "$@"
