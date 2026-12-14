package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
)

func TestGroupProgressIsVisibleBeforeCommandFinishes(t *testing.T) {
	t.Parallel()
	var output bytes.Buffer
	written := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- executeGroups([]commandGroup{{Label: "example/package group 1/1"}}, 1, func(_ commandGroup, stream io.Writer) error {
			// Hide Reader's WriterTo to exercise the same io.Copy path as exec.
			_, err := io.Copy(stream, struct{ io.Reader }{strings.NewReader("=== RUN   TestCurrent\n")})
			close(written)
			<-release
			return err
		}, &output)
	}()
	<-written
	visible := output.String()
	if !strings.Contains(visible, "raceplan: progress example/package group 1/1: === RUN   TestCurrent\n") {
		t.Errorf("test start is not visible before command completion: %q", visible)
	}
	if strings.Contains(visible, "raceplan: output") {
		t.Errorf("final output block appeared before command completion: %q", visible)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(output.String(), "raceplan: output example/package group 1/1\n=== RUN   TestCurrent\n") {
		t.Fatalf("final package block changed: %q", output.String())
	}
}

func TestProgressOutputRetainsChunksAndOnlyReportsTopLevelEvents(t *testing.T) {
	t.Parallel()
	const original = "=== RUN   TestTop\r\n=== RUN   TestTop/sub\n--- PASS: TestTop (0.12s)\n    --- PASS: TestTop/sub (0.10s)\nlog without final newline"
	var output bytes.Buffer
	var outputMu sync.Mutex
	stream := progressOutput{label: "example/package", output: &output, outputMu: &outputMu}
	for _, chunk := range []string{original[:5], original[5:19], original[19:48], original[48:]} {
		if n, err := stream.Write([]byte(chunk)); err != nil || n != len(chunk) {
			t.Fatalf("write %d bytes: n=%d err=%v", len(chunk), n, err)
		}
	}
	if string(stream.Bytes()) != original {
		t.Fatalf("buffered output changed: %q", stream.Bytes())
	}
	want := "raceplan: progress example/package: === RUN   TestTop\n" +
		"raceplan: progress example/package: --- PASS: TestTop (0.12s)\n"
	if output.String() != want {
		t.Fatalf("progress = %q, want %q", output.String(), want)
	}
}

func TestCatalogListsSplitPackagesTogetherAndRetainsFailure(t *testing.T) {
	t.Parallel()
	listed := []listedPackage{
		{ImportPath: "example/first", TestGoFiles: []string{"test.go"}, Dir: t.TempDir()},
		{ImportPath: "example/second", TestGoFiles: []string{"test.go"}, Dir: t.TempDir()},
	}
	for _, item := range listed {
		if err := os.WriteFile(filepath.Join(item.Dir, "test.go"), []byte("package example\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	hints := timingHints{SplitPackages: []string{"example/first", "example/second"}}
	var output bytes.Buffer
	sentinel := errors.New("listing failed")
	_, err := discoverCatalog(listed, hints, &output, func(paths []string) (map[string][]string, error) {
		if !reflect.DeepEqual(paths, hints.SplitPackages) || !strings.Contains(output.String(), "catalog listing example/first example/second") {
			t.Fatalf("packages=%v progress=%q", paths, output.String())
		}
		return nil, sentinel
	})
	if !errors.Is(err, sentinel) || !strings.Contains(output.String(), "catalog finished 2 packages in ") {
		t.Fatalf("progress=%q err=%v", output.String(), err)
	}
	_, err = discoverCatalog(listed, hints, io.Discard, func([]string) (map[string][]string, error) {
		return map[string][]string{"example/first": {"TestOne"}}, nil
	})
	if err == nil || !strings.Contains(err.Error(), "example/second") {
		t.Fatalf("missing second package: %v", err)
	}
	_, err = discoverCatalog(listed, timingHints{}, io.Discard, func([]string) (map[string][]string, error) {
		t.Fatal("no split packages should require listing")
		return nil, nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestCatalogSeparatesInterleavedTestLists(t *testing.T) {
	t.Parallel()
	const first = `{"Action":"output","Package":"one","Output":"TestSame\n"}`
	const events = first + `
{"Action":"output","Package":"two","Output":"TestSame\r\n"}
{"Action":"build-output","Package":"one","Output":"TestDiagnostic\n"}
{"Action":"output","Package":"one","Output":"ExampleEntry\nTestSecond\n"}
{"Action":"output","Package":"two","Output":"FuzzExample\n"}
{"Action":"output","Package":"one","Output":"ok one 1.0s\n"}`
	got, err := decodeTestLists(strings.NewReader(events))
	want := map[string][]string{"one": {"ExampleEntry", "TestSame", "TestSecond"}, "two": {"FuzzExample", "TestSame"}}
	if err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, %v", got, err)
	}
	for _, bad := range []string{events + first, events + "{"} {
		if _, err := decodeTestLists(strings.NewReader(bad)); err == nil {
			t.Fatal("accepted a duplicate test or truncated event")
		}
	}
}
