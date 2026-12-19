package web

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"

	"github.com/waiting-here/NonbiriAPI/internal/artwork"
	"github.com/waiting-here/NonbiriAPI/internal/host"
	"github.com/waiting-here/NonbiriAPI/internal/httperr"
	"github.com/waiting-here/NonbiriAPI/internal/observability"
)

// Site identifies one of the two embedded SPAs.
type Site string

const (
	SiteUnknown Site = ""
	SiteAdmin   Site = "admin"
	SiteUser    Site = "user"
)

// The embedded filesystems for each site are resolved once at init. Which
// implementation backs them (stub placeholders vs. real dist output) is chosen
// by the build tag in embed_stub.go / embed_dist.go.
var (
	adminFS = embeddedAdmin()
	userFS  = embeddedUser()
	// Vite emits imported media here. Files copied from public/ keep their
	// stable paths and must still revalidate, even with hash-like filenames.
	hashedBundle = regexp.MustCompile(`^assets/([^/]+-[A-Za-z0-9_-]{8}\.(js|css|mp3)|` +
		`media/[^/]+-[A-Za-z0-9_-]{8}\.(webp|png|svg|woff2|wav|flac))$`)
)

func siteFS(site Site) fs.FS {
	switch site {
	case SiteAdmin:
		return adminFS
	case SiteUser:
		return userFS
	default:
		return nil
	}
}

// PickSite maps a host only when the configured user and admin hosts are
// supplied. An unknown, malformed, or unconfigured host always returns
// SiteUnknown; there is no implicit user-site fallback.
func PickSite(raw string, configured ...string) Site {
	if len(configured) != 2 {
		return SiteUnknown
	}
	matcher, err := host.NewMatcher(configured[0], configured[1])
	if err != nil {
		return SiteUnknown
	}
	switch matcher.Match(raw) {
	case host.StationAdmin:
		return SiteAdmin
	case host.StationUser:
		return SiteUser
	default:
		return SiteUnknown
	}
}

// SPAHandler serves a single site's embedded SPA. Unknown paths fall back to
// the site index.html so client-side routing works. The fallback response and
// any direct index.html request are sent with Cache-Control: no-store so a
// stale SPA bundle from a previous binary never shadows a redeploy.
// Content-hashed JavaScript and CSS can be cached across visits.
func SPAHandler(site Site) http.Handler {
	return spaHandlerForSite(site, nil)
}

func spaHandlerForSite(site Site, disabled func() bool) http.Handler {
	fsys := siteFS(site)
	if fsys == nil {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			httperr.WriteError(w, httperr.New(httperr.CodeInternal, "site is not configured"))
		})
	}
	return spaHandlerWithArtworkPolicy(fsys, artwork.Default(), disabled)
}

func spaHandler(fsys fs.FS) http.Handler {
	return spaHandlerWithArtworkPolicy(fsys, artwork.Default(), nil)
}

// Stable asset URLs must revalidate across releases. In particular the game
// document and rules module must agree on the binary layout of each frame.
// Reuse the hashes computed at build time without reading the assets again.
func stableAssetETags(fsys fs.FS) map[string]string {
	raw, err := fs.ReadFile(fsys, "build-manifest.json")
	var manifest struct {
		Files map[string]string `json:"files"`
	}
	if err != nil || json.Unmarshal(raw, &manifest) != nil {
		return nil
	}
	tags := make(map[string]string)
	for name, digest := range manifest.Files {
		if strings.HasPrefix(name, "assets/") && !hashedBundle.MatchString(name) {
			tags[name] = `"` + digest + `"`
		}
	}
	return tags
}

// A version in an old document is not evidence about the current file.
// Only an exact match against the embedded build manifest is immutable.
func versionedImage(name, query, tag string) bool {
	if !strings.HasSuffix(name, ".webp") && !strings.HasSuffix(name, ".png") {
		return false
	}
	const prefix = `"sha256:`
	const versionLength = 16
	return len(tag) == len(prefix)+64+1 && strings.HasPrefix(tag, prefix) &&
		query == "v="+tag[len(prefix):len(prefix)+versionLength]
}

func spaHandlerWithArtworkPolicy(fsys fs.FS, catalog *artwork.Catalog, disabled func() bool) http.Handler {
	fileServer := http.FileServer(http.FS(fsys))
	tags := stableAssetETags(fsys)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		clean := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if clean == "" || clean == "." {
			clean = "index.html"
		}
		if relative, ok := strings.CutPrefix(clean, "assets/gacha/"); ok {
			if rating, known := catalog.AssetRating(relative); (!known && artworkImagePath(relative)) || rating == artwork.R18 {
				w.Header().Set("Cache-Control", "no-store")
				if !known || disabled == nil || disabled() {
					if httperr.WriteBrowserError(w, httperr.New(httperr.CodeForbidden, "artwork unavailable")) {
						return
					}
					http.Error(w, "artwork unavailable", http.StatusForbidden)
					return
				}
			}
		}
		if _, err := fs.Stat(fsys, clean); err != nil {
			observability.MarkResponseCategory(r.Context(), "spa_fallback")
			serveIndexNoStore(w, fsys)
			return
		}
		if clean == "index.html" {
			w.Header().Set("Cache-Control", "no-store")
		} else if w.Header().Get("Cache-Control") != "no-store" {
			tag := tags[clean]
			if hashedBundle.MatchString(clean) || versionedImage(clean, r.URL.RawQuery, tag) {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if tag != "" {
				w.Header().Set("Cache-Control", "public, no-cache")
				w.Header().Set("ETag", tag)
			}
		}
		fileServer.ServeHTTP(w, r)
	})
}

func artworkImagePath(relative string) bool {
	switch strings.ToLower(path.Ext(relative)) {
	case ".webp", ".png", ".jpg", ".jpeg", ".gif", ".avif", ".svg", ".bmp":
		return true
	default:
		return false
	}
}

// serveIndexNoStore writes the index.html with no-store headers. Used for both
// the SPA fallback and (conceptually) the root entry.
func serveIndexNoStore(w http.ResponseWriter, fsys fs.FS) {
	b, err := fs.ReadFile(fsys, "index.html")
	if err != nil {
		if httperr.WriteBrowserError(w, httperr.New(httperr.CodeNotFound, "not found")) {
			return
		}
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(b)
}

// NewMultiHandler routes only the configured station hosts to their own
// embedded SPA. When used behind httpmw, the validated station in the request
// context is authoritative; the host matcher is retained for direct tests and
// other safe compositions.
func NewMultiHandler(configured ...string) http.Handler {
	return NewMultiHandlerWithArtworkPolicy(nil, configured...)
}

// NewMultiHandlerWithArtworkPolicy checks the current policy before serving rated
// assets on either station. A nil policy keeps rated artwork disabled.
func NewMultiHandlerWithArtworkPolicy(disabled func() bool, configured ...string) http.Handler {
	return newMultiHandler(spaHandlerForSite(SiteAdmin, disabled), spaHandlerForSite(SiteUser, disabled), configured...)
}

func newMultiHandler(admin, user http.Handler, configured ...string) http.Handler {
	var matcher host.Matcher
	matcherReady := len(configured) == 2
	if matcherReady {
		var err error
		matcher, err = host.NewMatcher(configured[0], configured[1])
		matcherReady = err == nil
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		station, inContext := host.StationFromContext(r.Context())
		if !inContext && matcherReady {
			switch matcher.Match(r.Host) {
			case host.StationAdmin:
				station = host.StationAdmin
			case host.StationUser:
				station = host.StationUser
			default:
				station = host.StationUnknown
			}
		}
		switch station {
		case host.StationAdmin:
			admin.ServeHTTP(w, r)
		case host.StationUser:
			user.ServeHTTP(w, r)
		default:
			httperr.WriteError(w, httperr.New(httperr.CodeInvalidRequest, "misdirected request"))
		}
	})
}
