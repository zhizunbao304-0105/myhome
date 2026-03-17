FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

EXPOSE 8000

CMD ["sh", "-c", "PORT=${PORT:-8000} node server.js"]
