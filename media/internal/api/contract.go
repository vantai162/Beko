package api

// Contract coordinator → media server (docs/research/service-boundary.md); đổi cùng
// server/Beko.Server/Contracts/MediaContracts.cs.

// Health trả về ở GET /v1/health. BootID đổi mỗi lần process khởi động để coordinator biết media server vừa restart.
type Health struct {
	BootID  string `json:"bootId"`
	Version string `json:"version"`
}
