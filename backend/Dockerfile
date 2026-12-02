# Tutela server image. Build from the repository root:
#   docker build -f backend/Dockerfile --build-arg GO_IMAGE=<name@sha256:...> --build-arg RUNTIME_IMAGE=<name@sha256:...> .
# Both base images are pinned by digest. Neither build arg has a default, and a tag-only value stops the build.
ARG GO_IMAGE
ARG RUNTIME_IMAGE

FROM ${GO_IMAGE} AS build
ARG GO_IMAGE
ARG RUNTIME_IMAGE
RUN for ref in "$GO_IMAGE" "$RUNTIME_IMAGE"; do \
      printf '%s' "$ref" | grep -Eq '^[^[:space:]@]+@sha256:[0-9a-f]{64}$' \
        || { echo "build stopped: GO_IMAGE and RUNTIME_IMAGE must each be a full name@sha256:<64 hex> reference, not a tag or a blank" >&2; exit 1; }; \
    done
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -o /out/server ./cmd/server

FROM ${RUNTIME_IMAGE}
COPY --from=build /out/server /app/server
COPY config/ /app/config/
ENV TUTELA_ROOT=/app
ENV TUTELA_CONFIG=config/tutela.mainnet.json
ENV TUTELA_SERVER_ADDR=0.0.0.0:8080
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/app/server", "-healthcheck"]
ENTRYPOINT ["/app/server"]
