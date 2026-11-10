// Command beamapp is the BeamApp server: static app, owner auth, signalling hub, TURN minting.
//
//	beamapp serve   -config /usr/local/etc/beamapp/config.json
//	beamapp passwd  -config /usr/local/etc/beamapp/config.json
//	beamapp version
package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"beamapp/server/internal/auth"
	"beamapp/server/internal/clock"
	"beamapp/server/internal/config"
	"beamapp/server/internal/httpapi"
	"beamapp/server/internal/metrics"
	sig "beamapp/server/internal/signal"
	"beamapp/server/internal/slots"
	"beamapp/server/internal/turn"
	"beamapp/server/internal/web"
	"beamapp/spec"
)

// version is set at build time: -ldflags "-X main.version=$(git describe --always --dirty)".
var version = "dev"

const defaultConfig = "/usr/local/etc/beamapp/config.json"

const usage = `beamapp: BeamApp server

Usage:
  beamapp serve   [-config path]   run the server (SIGTERM drains, then exits 0)
  beamapp passwd  [-config path]   set the owner passphrase (prompts twice, no echo)
  beamapp version                  print the build version

Default config: ` + defaultConfig + `
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	cmd, args := os.Args[1], os.Args[2:]
	fs := flag.NewFlagSet(cmd, flag.ExitOnError)
	cfgPath := fs.String("config", defaultConfig, "path to config.json")
	fs.Usage = func() { fmt.Fprint(os.Stderr, usage) }
	_ = fs.Parse(args)

	var err error
	switch cmd {
	case "serve":
		err = serve(*cfgPath)
	case "passwd":
		err = passwd(*cfgPath)
	case "version":
		fmt.Println(version)
	case "-h", "--help", "help":
		fmt.Print(usage)
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "beamapp:", err)
		os.Exit(1)
	}
}

func serve(path string) error {
	log := slog.New(slog.NewJSONHandler(os.Stderr, nil))
	cfg, err := config.Load(path)
	if err != nil {
		return err
	}
	if cfg.OwnerHash == "" {
		log.Warn("no owner passphrase set; run `beamapp passwd`", "event", "config")
	}

	c := clock.Real{}
	m := metrics.New()
	store := slots.New(c, rand.Reader)
	var minter turn.Minter
	if cfg.Turn.Enabled {
		minter = turn.NewCloudflare(cfg.Turn.KeyID, cfg.TurnAPIToken, &http.Client{})
	}
	turnSvc := turn.NewService(minter, c)
	hub := sig.NewHub(store, c, m)
	store.OnClose(func(id slots.ID, reason string) {
		m.Inc("slot.close." + reason)
		// RevokeSlot ignores ctx and gives each revoke its own timeout (Q40).
		// Async: hooks run inline in Sweep and in socket readers; a slow Cloudflare must not stall them. Bounded by RevokeSlot's own timeouts.
		go turnSvc.RevokeSlot(context.Background(), id)
	})
	// Failed revokes are counted inside turn; copy new ones into metrics.TurnRevoked on each janitor tick (Q43).
	var revMu sync.Mutex
	var revSeen int64
	syncRevokeErrs := func() {
		revMu.Lock()
		defer revMu.Unlock()
		for n := turnSvc.RevokeErrors(); revSeen < n; revSeen++ {
			m.Inc(metrics.TurnRevoked)
		}
	}

	router := httpapi.NewRouter(httpapi.Deps{
		Config: cfg, Clock: c, Store: store,
		Sessions: auth.NewSessions(c), Invites: auth.NewInvites(c), Throttle: auth.NewLoginThrottle(c),
		Turn: turnSvc, Hub: hub, Metrics: m,
		Static: web.New(web.Embedded(), cfg.Origin, cfg.Dev),
	})
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           router,
		ReadHeaderTimeout: time.Duration(spec.P.Server.ReadHeaderTimeoutMs) * time.Millisecond,
	}
	msrv := &http.Server{Addr: cfg.MetricsListen, Handler: m.Handler(), ReadHeaderTimeout: 5 * time.Second}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()

	go func() {
		t := time.NewTicker(time.Duration(spec.P.Slot.JanitorEveryMs) * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				store.Sweep()
				syncRevokeErrs()
			}
		}
	}()
	go func() {
		if err := msrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("metrics listener", "event", "listen", "reason", err.Error())
		}
	}()
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	// Selected non-secret fields only: Config holds TurnAPIToken.
	log.Info("serving", "event", "start", "version", version) // server.md 4 allows only event, slot, reason, status, dur_ms, version

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	log.Info("draining", "event", "drain")
	drainCtx, cancel := context.WithTimeout(context.Background(), cfg.DrainTimeout())
	defer cancel()
	hub.Drain(drainCtx) // returns early once every signalling socket has gone (server.md 4)
	_ = msrv.Close()
	// Fresh, short context: drainCtx may already be spent, and only plain HTTP requests remain.
	shutCtx, cancelShut := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelShut()
	return srv.Shutdown(shutCtx)
}

func passwd(path string) error {
	if _, err := os.Stat(path); err != nil {
		return err
	}
	first, err := readSecret("New owner passphrase: ")
	if err != nil {
		return err
	}
	if len(first) < 12 {
		return errors.New("passphrase must be at least 12 characters")
	}
	second, err := readSecret("Repeat passphrase: ")
	if err != nil {
		return err
	}
	if first != second {
		return errors.New("passphrases do not match")
	}
	phc, err := auth.HashPassphrase(first)
	if err != nil {
		return err
	}
	if err := config.SetOwnerHash(path, phc); err != nil {
		return err
	}
	fmt.Println("Owner passphrase updated. Restart the server to apply: sudo launchctl kickstart -k system/com.beamapp.server")
	return nil
}

// readSecret reads one line from the terminal with echo off (stty, so no extra dependency).
func readSecret(prompt string) (string, error) {
	tty, err := os.OpenFile("/dev/tty", os.O_RDWR, 0)
	if err != nil {
		return "", fmt.Errorf("passwd needs a terminal: %w", err)
	}
	defer tty.Close()
	fmt.Fprint(tty, prompt)
	off := exec.Command("stty", "-echo")
	off.Stdin = tty
	if err := off.Run(); err != nil {
		return "", err
	}
	defer func() {
		on := exec.Command("stty", "echo")
		on.Stdin = tty
		_ = on.Run()
		fmt.Fprintln(tty)
	}()
	line, err := bufio.NewReader(tty).ReadString('\n')
	return strings.TrimRight(line, "\r\n"), err
}
