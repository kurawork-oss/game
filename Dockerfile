# LIVANT ZERO SYSTEM — 常時起動サーバー用（Railway / Render / Fly.io など）
# 進行状態・COIN・アップロードした動画や画像は /data に保存されるので、/data に永続ボリューム（ディスク）をマウントしてください。
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
ENV PORT=3000 DATA_DIR=/data MEDIA_DIR=/data/media
EXPOSE 3000
CMD ["node", "server.js"]
