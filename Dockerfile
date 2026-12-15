FROM mcr.microsoft.com/playwright:v1.50.1-noble

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY src ./src

ENV NODE_ENV=production
ENV HEADLESS=true
ENV BROWSER_CHANNEL=chromium
ENV STORAGE_STATE_FILE=/app/data/storage-state.json
ENV STATE_FILE=/app/data/state.json
ENV DOWNLOAD_DIR=/app/materiales
ENV LOGS_DIR=/app/logs
ENV TZ=America/Lima

RUN mkdir -p /app/data /app/materiales /app/logs

CMD ["node", "src/index.js"]
