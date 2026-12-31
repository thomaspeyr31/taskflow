# --- build stage ---
FROM node:26-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
# COPY keeps the permissions of the host files. Make them readable by any user,
# because Kubernetes runs the image with its own user id.
RUN chmod -R a+rX package.json src

# --- runtime stage ---
FROM node:26-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Get the latest Alpine fixes, and drop npm: the API runs with "node" only, and
# npm's own dependencies are a regular source of vulnerabilities.
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx

# non-root user
RUN addgroup -S app && adduser -S app -G app

COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/package.json ./package.json
COPY --from=build --chown=app:app /app/src ./src

USER app
EXPOSE 3000
CMD ["node", "src/index.js"]
