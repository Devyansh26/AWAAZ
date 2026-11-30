# Awaaz build images. No secret is needed, used or copied: keys are entered in the app.
# syntax=docker/dockerfile:1

FROM node:22.23.1-bookworm AS node-base
WORKDIR /app
ENV CI=true npm_config_update_notifier=false

# Typecheck, lint and tests.
FROM node-base AS check
COPY docker/check.sh /usr/local/bin/awaaz-check
CMD ["sh", "/usr/local/bin/awaaz-check"]

# Serves the JavaScript bundle to a connected phone.
FROM node-base AS metro
COPY docker/metro.sh /usr/local/bin/awaaz-metro
EXPOSE 8081
CMD ["sh", "/usr/local/bin/awaaz-metro"]

# Node, JDK 21 and the Android toolchain.
FROM eclipse-temurin:21-jdk-jammy AS android
ENV ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk CI=true
ENV PATH=$PATH:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl unzip git ninja-build file python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=node-base /usr/local/bin/node /usr/local/bin/node
COPY --from=node-base /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN mkdir -p $ANDROID_HOME/cmdline-tools \
    && curl -fsSL -o /tmp/tools.zip https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip \
    && unzip -q /tmp/tools.zip -d /tmp/tools \
    && mv /tmp/tools/cmdline-tools $ANDROID_HOME/cmdline-tools/latest \
    && rm -rf /tmp/tools /tmp/tools.zip
RUN yes | sdkmanager --licenses >/dev/null \
    && sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" \
       "ndk;27.1.12297006" "cmake;3.31.6" >/dev/null
WORKDIR /app
COPY docker/android.sh /usr/local/bin/awaaz-android
CMD ["sh", "/usr/local/bin/awaaz-android"]
