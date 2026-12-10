# SPDX-License-Identifier: MPL-2.0
# Relais WingPulse (Node) pour un VPS, derrière Caddy (voir compose.yaml). Construit depuis la racine du dépôt :
#   docker compose -f relay/node/deploy/compose.yaml up -d --build
FROM node:24-alpine

WORKDIR /app
# Manifestes des espaces de travail (npm les veut tous), puis seulement ce dont le relais a besoin.
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY relay/node/package.json relay/node/
COPY relay/cloudflare/package.json relay/cloudflare/
COPY plugin/package.json plugin/
RUN npm ci --omit=dev --workspace relay/node --no-audit --no-fund && npm cache clean --force
COPY core/src core/src
COPY relay/node/src relay/node/src

# Jamais root ; en clair seulement sur le réseau Docker interne, Caddy fait le TLS devant.
USER node
ENV RELAY_HOST=0.0.0.0 RELAY_PORT=8787 RELAY_BEHIND_PROXY=1 NODE_ENV=production
EXPOSE 8787
CMD ["node", "relay/node/src/main.ts"]
