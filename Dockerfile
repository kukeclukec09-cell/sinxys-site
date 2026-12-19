# Public deploy image for sinxy's site.
# It installs yt-dlp and ffmpeg, builds the frontend, and serves the app on port 10000 (Render's default).

FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=10000

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg unzip \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSL --retry 3 -o /usr/local/bin/yt-dlp \
       https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
  && chmod +x /usr/local/bin/yt-dlp \
  && curl -fsSL --retry 3 -o /tmp/usque.zip \
       https://github.com/Diniboy1123/usque/releases/download/v5.0.0/usque_5.0.0_linux_amd64.zip \
  && unzip -q /tmp/usque.zip usque -d /usr/local/bin \
  && rm /tmp/usque.zip \
  && chmod +x /usr/local/bin/usque \
  && yt-dlp --version \
  && usque version \
  && ffmpeg -version | head -n 1

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY index.html vite.config.js ./
COPY public ./public
COPY src ./src
COPY server ./server

RUN npm run build \
  && npm prune --omit=dev \
  && chown -R node:node /app

USER node

EXPOSE 10000

CMD ["npm", "start"]
