FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY . .
ARG VERSION=dev
RUN CGO_ENABLED=0 go build -ldflags "-X main.version=${VERSION}" -o /out/media .

FROM scratch
COPY --from=build /out/media /media
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/media"]
