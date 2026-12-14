# The server image: the API and the WebSocket.
#
#   docker build -t walkie .
#   docker run -p 4000:4000 -e JWT_SECRET=... walkie

# Build the server bundle.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/mobile/package.json apps/mobile/
COPY packages/protocol/package.json packages/protocol/
# Only the server's and protocol's packages: the app's Expo/React Native tree is not needed here.
RUN npm ci --workspace=@walkie/server --workspace=@walkie/protocol --no-audit --no-fund
COPY apps/server apps/server
COPY packages/protocol packages/protocol
RUN npm run build -w @walkie/server

# Production dependencies of the server only, pinned by the lockfile.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/mobile/package.json apps/mobile/
COPY packages/protocol/package.json packages/protocol/
RUN npm ci --omit=dev --workspace=@walkie/server --ignore-scripts --no-audit --no-fund

FROM node:24-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./dist
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
