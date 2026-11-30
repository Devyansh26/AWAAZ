set -eu
. /src/docker/copy-source.sh
cd /app
npm ci --no-audit --no-fund
echo "Metro is starting. On the computer the phone is plugged into, run:"
echo "  adb reverse tcp:8081 tcp:8081"
exec npx react-native start --host 0.0.0.0
