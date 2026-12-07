# API and worker image. Build from the repository root:
#   docker build -f server/Dockerfile .
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci -w server --omit=dev --ignore-scripts && npm cache clean --force
COPY server/ server/
WORKDIR /app/server
USER node
EXPOSE 8787
CMD ["node", "src/index.js"]
