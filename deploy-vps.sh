#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  Despliegue 24/7 en VPS Linux - UNC Monitor Bot"
echo "============================================================"

# 1. Instalar Docker si no está presente
if ! command -v docker >/dev/null 2>&1; then
  echo "[1/4] Instalando Docker..."
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "$USER" || true
fi

# 2. Preparar carpeta persistente ./data
echo "[2/4] Preparando carpeta ./data..."
mkdir -p data materiales logs

if [ -f storage-state.json ] && [ ! -f data/storage-state.json ]; then
  mv storage-state.json data/storage-state.json
fi

if [ -f state.json ] && [ ! -f data/state.json ]; then
  mv state.json data/state.json
fi

if [ ! -f .env ]; then
  echo "ERROR: Falta el archivo .env en esta carpeta."
  exit 1
fi

if [ ! -f data/storage-state.json ]; then
  echo "ERROR: Falta data/storage-state.json (generalo en Windows con 'npm run export-session' y subelo con scp)."
  exit 1
fi

# 3. Construir y levantar contenedor 24/7
echo "[3/4] Construyendo imagen Docker..."
sudo docker compose up -d --build

echo "[4/4] Bot en ejecucion 24/7! Mostrando logs recientes:"
sudo docker compose logs --tail=30
echo ""
echo "Comandos utiles:"
echo "  sudo docker compose logs -f       # Ver logs en tiempo real"
echo "  sudo docker compose restart       # Reiniciar bot"
echo "  sudo docker compose down          # Detener bot"
