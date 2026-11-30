set -eu
. /src/docker/copy-source.sh
cd /app
npm ci --no-audit --no-fund

case "${AWAAZ_ABIS:-arm64-v8a}" in
  all) abis=armeabi-v7a,arm64-v8a,x86,x86_64 ;;
  *) abis=${AWAAZ_ABIS:-arm64-v8a} ;;
esac

mkdir -p /out
# A debug APK normally loads its JavaScript from Metro. Bundling it in lets the APK run on its
# own; with Metro reachable, Metro still wins.
mkdir -p android/app/src/main/assets
npx react-native bundle --platform android --dev false --entry-file index.js \
  --bundle-output android/app/src/main/assets/index.android.bundle \
  --assets-dest android/app/src/main/res

cd android
sh gradlew --no-daemon assembleDebug "-PreactNativeArchitectures=$abis"
cp app/build/outputs/apk/debug/app-debug.apk /out/awaaz-debug.apk
chown "${HOST_UID:-1000}:${HOST_GID:-1000}" /out/awaaz-debug.apk 2>/dev/null || true
echo "Built dist/awaaz-debug.apk for $abis"
