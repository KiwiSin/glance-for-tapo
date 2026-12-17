# Glance for Tapo is a Cloudflare Worker. This image runs it on your own server with
# Wrangler's local runtime (workerd + local D1), so no Cloudflare account is needed.
# workerd needs glibc, so this is Debian rather than Alpine.
FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force
COPY . .
RUN npm run build && mkdir -p /data && chown -R node:node /app /data
ENV HOME=/tmp \
    WRANGLER_SEND_METRICS=false \
    CLOUDFLARE_INCLUDE_PROCESS_ENV=true \
    X_LOCAL_EXPLORER=false
USER node
WORKDIR /app/site
EXPOSE 3002
# The gateway adds the two-user login and HTTPS, and starts the viewer behind it.
CMD ["node", "../docker/gateway.mjs"]
