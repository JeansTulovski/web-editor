FROM python:3.12-alpine

WORKDIR /app

RUN apk add --no-cache git \
    && pip install --no-cache-dir pyyaml

COPY app.py /app/app.py
COPY static /app/static

ENV HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data

EXPOSE 8080

CMD ["python3", "/app/app.py"]
