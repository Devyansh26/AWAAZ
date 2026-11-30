set -eu
. /src/docker/copy-source.sh
cd /app
npm ci --no-audit --no-fund
npm run check
