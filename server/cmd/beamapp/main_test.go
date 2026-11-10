package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"beamapp/server/internal/testutil"
)

// freePort returns a loopback port that was free a moment ago.
func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

// Smoke test (server.md 4): build the binary, serve a dev config, /healthz 200, SIGTERM exits 0 within drain + 6 s.
func TestServeHealthzAndSigtermExitsZero(t *testing.T) {
	defer testutil.Recover(t)
	dir := t.TempDir()
	bin := filepath.Join(dir, "beamapp")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	port, mport := freePort(t), freePort(t)
	cfg := filepath.Join(dir, "config.json")
	body := fmt.Sprintf(`{"listen":"127.0.0.1:%d","origin":"http://127.0.0.1:%d","metricsListen":"127.0.0.1:%d","dev":true,"drainMs":500,"turn":{"enabled":false}}`, port, port, mport)
	if err := os.WriteFile(cfg, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}

	if out, err := exec.Command(bin, "version").Output(); err != nil || strings.TrimSpace(string(out)) == "" {
		t.Fatalf("version: %q %v", out, err)
	}

	cmd := exec.Command(bin, "serve", "-config", cfg)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() { _ = cmd.Process.Kill() })

	url := fmt.Sprintf("http://127.0.0.1:%d/healthz", port)
	testutil.Eventually(t, 5*time.Second, "healthz 200", func() bool {
		r, err := http.Get(url)
		if err != nil {
			return false
		}
		r.Body.Close()
		return r.StatusCode == 200
	})

	if err := cmd.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("exit: %v", err)
		}
	case <-time.After(500*time.Millisecond + 6*time.Second):
		t.Fatal("no exit within drainMs + 6 s")
	}
}
