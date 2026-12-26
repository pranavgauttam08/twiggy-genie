FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Files keep the permissions they had on the build machine; the unprivileged user must be able to read them.
RUN chmod -R a+rX data src
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production PORT=3000
RUN mkdir -p .data && chown node:node .data
USER node
EXPOSE 3000
CMD ["npm", "start"]
