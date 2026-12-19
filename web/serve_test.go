package web

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/waiting-here/NonbiriAPI/internal/artwork"
)

func TestStubFSContainsIndex(t *testing.T) {
	for _, site := range []Site{SiteAdmin, SiteUser} {
		fsys := siteFS(site)
		if _, err := fs.Stat(fsys, "index.html"); err != nil {
			t.Errorf("%s: index.html missing in embedded FS: %v", site, err)
			continue
		}
		b, err := fs.ReadFile(fsys, "index.html")
		if err != nil {
			t.Errorf("%s: read index.html: %v", site, err)
			continue
		}
		if !strings.Contains(string(b), "NonbiriAPI") {
			t.Errorf("%s: index.html marker missing", site)
		}
	}
}

func TestPickSiteConfiguredBoundary(t *testing.T) {
	cases := map[string]Site{
		"admin.example.com":        SiteAdmin,
		"admin.example.com:8080":   SiteAdmin,
		"ADMIN.Example.com.":       SiteAdmin,
		"example.com":              SiteUser,
		"example.com:8080":         SiteUser,
		"EXAMPLE.COM.":             SiteUser,
		"localhost":                SiteUnknown,
		"unknown.example.com":      SiteUnknown,
		"admin.example.com:broken": SiteUnknown,
		"":                         SiteUnknown,
	}
	for raw, want := range cases {
		if got := PickSite(raw, "example.com", "admin.example.com"); got != want {
			t.Errorf("PickSite(%q) = %q, want %q", raw, got, want)
		}
	}
	if got := PickSite("example.com"); got != SiteUnknown {
		t.Fatalf("PickSite without configured hosts = %q, want unknown", got)
	}
}

func TestSPAHandlerIndexAndFallback(t *testing.T) {
	h := SPAHandler(SiteUser)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET / status = %d, want 200", rec.Code)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("GET / cache-control = %q, want no-store", cc)
	}
	if !strings.Contains(rec.Body.String(), "NonbiriAPI") {
		t.Fatalf("GET / body missing marker: %q", rec.Body.String())
	}

	// Unknown client route falls back to index.html (SPA routing).
	fb := httptest.NewRecorder()
	h.ServeHTTP(fb, httptest.NewRequest(http.MethodGet, "/some/deep/route", nil))
	if fb.Code != http.StatusOK {
		t.Fatalf("fallback status = %d, want 200", fb.Code)
	}
	if cc := fb.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("fallback cache-control = %q, want no-store", cc)
	}
	if !strings.Contains(fb.Body.String(), "NonbiriAPI") {
		t.Fatalf("fallback body missing marker: %q", fb.Body.String())
	}
}

func TestSPAHandlerCachesOnlyExistingContentHashedBundles(t *testing.T) {
	h := spaHandler(fstest.MapFS{
		"index.html":                             {Data: []byte("<html>current build</html>")},
		"assets/index-Ab12_9-x.js":               {Data: []byte("export default 1")},
		"assets/index-Z1234567.css":              {Data: []byte("body {color:red}")},
		"assets/fixed.js":                        {Data: []byte("export default 2")},
		"assets/card-Ab123456.webp":              {Data: []byte("image")},
		"assets/media/cover-Ab12_9-x.webp":       {Data: []byte("file")},
		"assets/media/mark-f1234567.svg":         {Data: []byte("file")},
		"assets/media/shot-1v8uQp4N.png":         {Data: []byte("file")},
		"assets/media/body-09d9ABAZ.woff2":       {Data: []byte("file")},
		"assets/media/wave-pE3sdQ0W.wav":         {Data: []byte("file")},
		"assets/media/menu-aB_3oiQ7.flac":        {Data: []byte("file")},
		"assets/media/fixed.webp":                {Data: []byte("file")},
		"assets/media/o-Ab12.webp":               {Data: []byte("file")},
		"assets/media/rules-1v8uQp4N.json":       {Data: []byte("file")},
		"assets/media/nested/hero-Ab123456.webp": {Data: []byte("file")},
		"assets/harbor-win-tblqBkPI.mp3":         {Data: []byte("audio")},
		"build-manifest.json":                    {Data: []byte("{}")},
	})
	for _, tc := range []struct{ path, cache string }{
		{"/assets/index-Ab12_9-x.js", "public, max-age=31536000, immutable"},
		{"/assets/index-Z1234567.css?v=1", "public, max-age=31536000, immutable"},
		{"/assets/harbor-win-tblqBkPI.mp3", "public, max-age=31536000, immutable"},
		{"/assets/fixed.js", ""},
		{"/assets/card-Ab123456.webp", ""},
		{"/assets/media/cover-Ab12_9-x.webp", "public, max-age=31536000, immutable"},
		{"/assets/media/mark-f1234567.svg", "public, max-age=31536000, immutable"},
		{"/assets/media/shot-1v8uQp4N.png", "public, max-age=31536000, immutable"},
		{"/assets/media/body-09d9ABAZ.woff2", "public, max-age=31536000, immutable"},
		{"/assets/media/wave-pE3sdQ0W.wav", "public, max-age=31536000, immutable"},
		{"/assets/media/menu-aB_3oiQ7.flac", "public, max-age=31536000, immutable"},
		{"/assets/media/fixed.webp", ""},
		{"/assets/media/o-Ab12.webp", ""},
		{"/assets/media/rules-1v8uQp4N.json", ""},
		{"/assets/media/nested/hero-Ab123456.webp", ""},
		{"/assets/media/no-longer-here-9ad3413T.webp", "no-store"},
		{"/build-manifest.json", ""},
		{"/assets/oldbuild-Ab123456.js", "no-store"},
		{"/games/gacha", "no-store"},
		{"/", "no-store"},
		{"/index.html", "no-store"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				w := httptest.NewRecorder()
				h.ServeHTTP(w, httptest.NewRequest(method, tc.path, nil))
				if got := w.Header().Get("Cache-Control"); got != tc.cache {
					t.Fatalf("%s cache=%q want=%q", method, got, tc.cache)
				}
			}
		})
	}
}

func TestStableAssetsRevalidateAcrossBuilds(t *testing.T) {
	for _, name := range []string{
		"assets/whale-haven/bay.webp",
		"assets/bluewhale/harbor.html",
		"assets/bluewhale/rules.wasm",
		"assets/bluewhale/crystal-tiers.svg",
	} {
		t.Run(name, func(t *testing.T) {
			files := fstest.MapFS{
				name:                  {Data: []byte("bay")},
				"build-manifest.json": {Data: []byte(`{"files":{"` + name + `":"sha256:old"}}`)},
			}
			serve := func(h http.Handler, tag string) *httptest.ResponseRecorder {
				r := httptest.NewRequest(http.MethodGet, "/"+name+"?game", nil)
				r.Header.Set("If-None-Match", tag)
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				return w
			}
			h := spaHandler(files)
			first := serve(h, "")
			tag := first.Header().Get("ETag")
			if tag == "" || first.Code != 200 || first.Body.String() != "bay" || first.Header().Get("Cache-Control") != "public, no-cache" {
				t.Fatal(first.Code, first.Header(), first.Body.String())
			}
			if again := serve(h, tag); again.Code != 304 || again.Body.Len() != 0 {
				t.Fatal(again.Code, again.Body.Len())
			}
			files["build-manifest.json"].Data = []byte(`{"files":{"` + name + `":"sha256:new"}}`)
			files[name].Data = []byte("new bay")
			if next := serve(spaHandler(files), tag); next.Code != 200 || next.Body.String() != "new bay" || next.Header().Get("ETag") == tag {
				t.Fatal(next.Code, next.Header(), next.Body.String())
			}
		})
	}
}

func TestVersionedImagesMatchCurrentContents(t *testing.T) {
	const fixed = "assets/whale-haven/props/bed.webp"
	const cover = "assets/lake-notes/cover.png"
	const old = "ac249b0527b490e2"
	const next = "0d28ce5b31d53206"
	const stable = "46038ef5720aa9c2"
	const long = "public, max-age=31536000, immutable"
	const check = "public, no-cache"
	build := func(version string) http.Handler {
		files := fstest.MapFS{}
		hashes := map[string]string{}
		for name, digest := range map[string]string{fixed: stable, cover: version, "assets/bluewhale/rules.wasm": version, "assets/bluewhale/harbor.html": version} {
			files[name] = &fstest.MapFile{Data: []byte(digest)}
			hashes[name] = "sha256:" + strings.Repeat(digest, 4)
		}
		manifest, err := json.Marshal(map[string]any{"files": hashes})
		if err != nil {
			t.Fatal(err)
		}
		files["build-manifest.json"] = &fstest.MapFile{Data: manifest}
		return spaHandler(files)
	}
	for _, version := range []string{old, next} {
		h := build(version)
		for _, call := range []struct{ path, cache, content string }{
			{fixed + "?v=" + stable, long, stable},
			{cover + "?v=" + version, long, version},
			{cover, check, version},
			{cover + "?v=unknown", check, version},
			{cover + "?v=" + version + "&v=other", check, version},
			{"assets/bluewhale/rules.wasm?v=" + version, check, version},
			{"assets/bluewhale/harbor.html?v=" + version, check, version},
		} {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/"+call.path, nil))
			if w.Code != 200 || w.Header().Get("Cache-Control") != call.cache || w.Body.String() != call.content {
				t.Errorf("%s: %d %s %q", call.path, w.Code, w.Header().Get("Cache-Control"), w.Body.String())
			}
		}
	}
	req := httptest.NewRequest(http.MethodGet, "/"+cover+"?v="+old, nil)
	req.Header.Set("If-None-Match", `"sha256:`+strings.Repeat(old, 4)+`"`)
	w := httptest.NewRecorder()
	build(next).ServeHTTP(w, req)
	if w.Code != 200 || w.Header().Get("Cache-Control") != check || w.Body.String() != next {
		t.Fatalf("old URL across builds: %d %s", w.Code, w.Body.String())
	}
}

func TestArtworkPolicyGuardsBothStationsBeforeStaticResponses(t *testing.T) {
	catalog, err := artwork.Parse([]byte(`{
 "version":1,"artworks":{
  "appearance:default":{"rating":"general"},"appearance:heart-moment":{"rating":"general"},
  "cover:permanent":{"rating":"general","name":"Safe","name_en":"Safe"},
  "card:restricted":{"rating":"r18"}
 },"assets":[
  {"owner":"card:restricted","files":["cards/restricted.webp","hires/cards/restricted.webp"],"prefixes":["motion/restricted/","hires/motion/restricted/"]},
  {"owner":"cover:permanent","files":["covers/permanent.webp"]}
 ]}`))
	if err != nil {
		t.Fatal(err)
	}
	modified := time.Unix(1700000000, 0).UTC()
	files := fstest.MapFS{"index.html": {Data: []byte("index")}, "assets/gacha/covers/permanent.webp": {Data: []byte("safe")}}
	files["build-manifest.json"] = &fstest.MapFile{Data: []byte(`{"files":{"assets/gacha/cards/restricted.webp":"sha256:0345ef684517abce0345ef684517abce0345ef684517abce0345ef684517abce"}}`)}
	paths := []string{"cards/restricted.webp", "hires/cards/restricted.webp", "motion/restricted/hero.png", "hires/motion/restricted/unused.webp"}
	for _, p := range paths {
		files["assets/gacha/"+p] = &fstest.MapFile{Data: []byte("restricted pixels"), ModTime: modified}
	}
	disabled := true
	calls := 0
	policy := func() bool { calls++; return disabled }
	handler := newMultiHandler(spaHandlerWithArtworkPolicy(files, catalog, policy), spaHandlerWithArtworkPolicy(files, catalog, policy), "user.example", "admin.example")
	request := func(method, host, target string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "https://"+host+target, nil)
		req.Header.Set("If-Modified-Since", modified.Format(http.TimeFormat))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}
	for _, host := range []string{"user.example", "admin.example"} {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			for _, p := range append(slices.Clone(paths), "motion/restricted/missing.png") {
				for _, target := range []string{"/assets/gacha/" + p, "/assets/gacha/" + p + "?rev=2", "/assets/gacha/" + p + "?v=0345ef684517abce", "/assets/gacha/../gacha/" + p, "/assets/gacha//" + p, "/assets/gacha/" + strings.ReplaceAll(p, "/", "%2F")} {
					w := request(method, host, target)
					if w.Code != http.StatusForbidden || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "pixels") || w.Body.String() == "index" {
						t.Fatalf("%s %s: %d %s", method, target, w.Code, w.Body.String())
					}
				}
			}
		}
	}
	before := calls
	for _, extension := range []string{"webp", "png", "jpg", "jpeg", "gif", "avif", "svg", "bmp"} {
		asset := "assets/gacha/unknown." + extension
		files[asset] = &fstest.MapFile{Data: []byte("unclassified pixels")}
		w := request(http.MethodGet, "user.example", "/"+asset)
		if w.Code != http.StatusForbidden || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "pixels") {
			t.Fatal(asset, w.Code, w.Body.String())
		}
	}
	for _, asset := range []string{"composition.json", "NOTICE.md", "audio/theme.ogg"} {
		files["assets/gacha/"+asset] = &fstest.MapFile{Data: []byte("ordinary")}
		if w := request(http.MethodGet, "user.example", "/assets/gacha/"+asset); w.Code != http.StatusOK || w.Body.String() != "ordinary" {
			t.Fatal(asset, w.Code, w.Body.String())
		}
	}
	if w := request(http.MethodGet, "user.example", "/assets/gacha/covers/permanent.webp"); w.Code != http.StatusOK || w.Body.String() != "safe" {
		t.Fatal(w.Code, w.Body.String())
	}
	if calls != before {
		t.Fatal("ordinary asset consulted runtime policy")
	}
	disabled = false
	if w := request(http.MethodGet, "user.example", "/assets/gacha/cards/restricted.webp?v=0345ef684517abce"); w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("rated art became cacheable", w.Header())
	}
	if w := request(http.MethodGet, "user.example", "/assets/gacha/unknown.svg"); w.Code != http.StatusForbidden || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("unclassified image allowed by global toggle", w.Code)
	}
	if w := request(http.MethodGet, "admin.example", "/assets/gacha/cards/restricted.webp"); w.Code != http.StatusNotModified || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code, w.Header())
	}
	req := httptest.NewRequest(http.MethodGet, "https://user.example/assets/gacha/cards/restricted.webp", nil)
	req.Header.Set("If-None-Match", `"sha256:0345ef684517abce0345ef684517abce0345ef684517abce0345ef684517abce"`)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Body.String() != "restricted pixels" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code, w.Body.String(), w.Header())
	}
	disabled = true
	if w := request(http.MethodGet, "user.example", "/assets/gacha/cards/restricted.webp"); w.Code != http.StatusForbidden {
		t.Fatal("toggle did not apply", w.Code)
	}
	nilHandler := spaHandlerWithArtworkPolicy(files, catalog, nil)
	w = httptest.NewRecorder()
	nilHandler.ServeHTTP(w, req)
	if w.Code != http.StatusForbidden {
		t.Fatal("nil policy was unsafe", w.Code)
	}
}
