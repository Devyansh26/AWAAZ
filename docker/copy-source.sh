# Copies the project into the container's own disk. Nothing is written back to the host, and
# the listed paths are never read: secrets, and outputs built for another machine.
mkdir -p /app
tar -C /src \
  --exclude='./.env' --exclude='./.env.*' --exclude='./.git' \
  --exclude='./node_modules' --exclude='./dist' \
  --exclude='./android/local.properties' --exclude='./android/.gradle' \
  --exclude='./android/build' --exclude='./android/app/build' --exclude='./android/app/.cxx' \
  --exclude='./android/app/release.keystore' \
  -cf - . | tar -C /app -xf -
