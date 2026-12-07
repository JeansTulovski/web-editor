FROM python:3.12-slim

WORKDIR /app

ARG APP_COMMIT=unknown

RUN apt-get update \
    && apt-get install -y --no-install-recommends git openssh-client \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app.py /app/app.py
COPY remote_hosts.py /app/remote_hosts.py
COPY static /app/static
COPY .git /tmp/.git
RUN (git --git-dir=/tmp/.git rev-parse HEAD 2>/dev/null || echo "${APP_COMMIT}") > /app/.app_commit \
    && rm -rf /tmp/.git

ENV HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    APP_COMMIT=${APP_COMMIT}

EXPOSE 8080

CMD ["python3", "/app/app.py"]
