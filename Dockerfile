FROM node:22-alpine
WORKDIR /app
COPY server/package.json ./server/
RUN cd server && npm install --omit=dev
COPY server/src ./server/src
COPY web ./web
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/src/index.js"]
