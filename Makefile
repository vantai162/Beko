# Lệnh dev chạy thẳng trên máy (cần .NET SDK 10, Go 1.27, Node 22, export BEKO_ADMIN_PASSWORD; xem AGENTS.md mục Lệnh).
# `make` hoặc `make help` để xem danh sách.

SLN := Beko.slnx

.DEFAULT_GOAL := help
.PHONY: help install dev run-media run-server run-web \
	ci ci-media ci-server ci-web \
	test test-media test-server test-web test-e2e \
	build build-media build-server build-web \
	format up up-dev down smoke testdata testdata-verify lab

help: ## Liệt kê lệnh
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "} {printf "  %-14s %s\n", $$1, $$2}'

install: ## Cài dependency của web
	cd web && npm ci

dev: ## Chạy cả ba service song song (Ctrl+C dừng hết); web ở http://localhost:5173
	$(MAKE) -j3 --no-print-directory run-media run-server run-web

run-media: ## Media server ở :8080
	cd media && go run .

run-server: ## Coordinator ở :5080, gọi media ở BEKO_MEDIA_URL (mặc định :8080)
	cd server && dotnet run --project Beko.Server

run-web: ## Vite ở :5173, proxy /api và /hubs tới BEKO_SERVER_URL (mặc định :5080)
	cd web && npm run dev

ci: ci-media ci-server ci-web ## Chạy đúng các bước CI của cả ba

ci-media: ## gofmt, vet, test, build
	cd media && test -z "$$(gofmt -l .)" || { gofmt -l .; exit 1; }
	cd media && go vet ./... && go test ./... && go build ./...

ci-server: ## format, build, test
	cd server && dotnet format $(SLN) --verify-no-changes && dotnet build $(SLN) -c Release && dotnet test $(SLN) -c Release --no-build

ci-web: ## format, lint, type-check, test, build
	cd web && npm run ci && npm run build

test: test-media test-server test-web ## Chỉ chạy test của cả ba

test-media:
	cd media && go test ./...

test-server:
	cd server && dotnet test $(SLN)

test-web:
	cd web && npm run test

test-e2e: ## E2E Away trên Chrome/Edge thật (cần npm run build trước)
	cd web && npm run test:e2e

test-e2e-persistence: ## E2E persistence qua restart container (thêm --local chạy cục bộ)
	cd web && npm run test:e2e:persistence

build: build-media build-server build-web ## Build cả ba

build-media: ## Binary ở media/media
	cd media && go build -o media .

build-server:
	cd server && dotnet build $(SLN) -c Release

build-web: ## Ra web/dist
	cd web && npm run build

format: ## Tự sửa format của cả ba
	cd media && gofmt -w .
	cd server && dotnet format $(SLN)
	cd web && npm run format

up: ## docker compose up --build -d
	docker compose up --build -d

up-dev: ## Như up nhưng web là Vite dev server, coordinator mở ở :5080
	docker compose -f compose.yaml -f compose.dev.yaml up --build -d

down: ## docker compose down (giữ volume)
	docker compose down

smoke: ## Kiểm web → coordinator → media server khi đang chạy (dev hoặc up)
	scripts/dev-smoke.sh

lab: ## Lab nhiều Viewer (Chrome headless, tự dựng service); thêm tuỳ chọn: make lab ARGS="--scenarios seek"
	scripts/lab.sh run $(ARGS)

testdata: ## Tạo bộ file test dùng chung vào testdata/media/out (cần ffmpeg, ffprobe)
	scripts/test-media.sh

testdata-verify: ## Kiểm đáp án của bộ file test đã tạo
	scripts/test-media.sh --verify
