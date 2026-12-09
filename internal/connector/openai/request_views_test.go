package openai

import (
	"bytes"
	"strings"
	"sync"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

// Exercise the same view methods passed to physical connectors.
type physicalView interface {
	RawField(string) ([]byte, bool)
	ExcludeFields([]string) error
	Clear()
}

func TestPhysicalViewsKeepFieldSelectionAndCleanupIndependent(t *testing.T) {
	test := func(t *testing.T, source physicalView, borrow func() physicalView, field string) {
		t.Helper()
		defer source.Clear()
		before, ok := source.RawField(field)
		if !ok {
			t.Fatal("fixture missing selected field")
		}
		defer clear(before)
		var workers sync.WaitGroup
		for i := 0; i < 4; i++ {
			workers.Go(func() {
				writer, reader := borrow(), borrow()
				defer reader.Clear()
				if err := writer.ExcludeFields([]string{field}); err != nil {
					t.Error(err)
					return
				}
				if _, present := writer.RawField(field); present {
					t.Error("excluded field still visible")
				}
				writer.Clear()
				value, ok := reader.RawField(field)
				if !ok || !bytes.Equal(value, before) {
					t.Error("sibling field changed")
				}
				clear(value)
			})
		}
		workers.Wait()
		got, _ := source.RawField(field)
		defer clear(got)
		if !bytes.Equal(got, before) {
			t.Fatal("view changed its prepared source")
		}
	}
	t.Run("chat", func(t *testing.T) {
		r, e := DecodeChatRequest(strings.NewReader(`{"model":"m","messages":[{"role":"user","content":"hello"}],"user":"private"}`), 1<<20)
		if e != nil {
			t.Fatal(e)
		}
		test(t, r, func() physicalView { return r.BorrowForAttempt() }, "user")
	})
	t.Run("embedding", func(t *testing.T) {
		r, e := DecodeEmbeddingRequest(strings.NewReader(`{"model":"m","input":"hello","dimensions":12}`), 1<<20)
		if e != nil {
			t.Fatal(e)
		}
		test(t, r, func() physicalView { return r.BorrowForAttempt() }, "dimensions")
	})
	t.Run("image", func(t *testing.T) {
		r, e := DecodeImageRequest(strings.NewReader(`{"model":"m","prompt":"hello","quality":"high"}`), 1<<20)
		if e != nil {
			t.Fatal(e)
		}
		test(t, r, func() physicalView { return r.BorrowForAttempt() }, "quality")
	})
	t.Run("decision", func(t *testing.T) {
		r := decodeDecision(t, `{"model":"m","input":"source","prompt_cache_key":"cache","questions":[{"type":"choice","name":"choice","instructions":"","choices":[{"value":"yes"},{"value":true}]}]}`)
		test(t, r, func() physicalView { return r.BorrowForAttempt() }, "prompt_cache_key")
	})
	t.Run("responses", func(t *testing.T) {
		r, e := DecodeInferenceRequest(strings.NewReader(`{"model":"m","input":"hello","temperature":0.3}`), contract.OperationResponses, 1<<20)
		if e != nil {
			t.Fatal(e)
		}
		test(t, r, func() physicalView { return r.BorrowForAttempt() }, "temperature")
	})
}

func TestChatEnvelopeTransferPreservesInputAndStreamValidation(t *testing.T) {
	body := []byte(`{"model":"m","messages":[{"role":"user","content":"hello"}],"user":"private"}`)
	envelope, err := InspectRequestEnvelope(body, 1<<20, contract.OperationChatCompletions)
	if err != nil {
		t.Fatal(err)
	}
	clear(body)
	raw := envelope.fields[0].value
	req, err := envelope.TakeChatRequest()
	if err != nil {
		t.Fatal(err)
	}
	envelope.Clear()
	view := req.BorrowForAttempt()
	view.Clear()
	if !bytes.Equal(raw, []byte(`"m"`)) {
		t.Fatal("an envelope or attempt wiped the retained body")
	}
	req.Clear()
	if !bytes.Equal(raw, make([]byte, len(raw))) {
		t.Fatal("last owner did not clear its body")
	}
	bad, err := InspectRequestEnvelope([]byte(`{"model":"m","messages":[],"stream":true,"stream_options":42}`), 1<<20, contract.OperationChatCompletions)
	if err != nil {
		t.Fatal(err)
	}
	defer bad.Clear()
	if _, err = bad.TakeChatRequest(); err == nil {
		t.Fatal("accepted malformed streaming options")
	}
}

func TestPhysicalStreamRewriteOwnsChangedBuffers(t *testing.T) {
	source, err := DecodeChatRequest(strings.NewReader(`{"model":"m","messages":[{"role":"user","content":"hello"}],"stream":false}`), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Clear()
	left, right := source.BorrowForAttempt(), source.BorrowForAttempt()
	defer right.Clear()
	rewritten, err := left.WithStream(true)
	if err != nil {
		t.Fatal(err)
	}
	left.Clear()
	if raw, _ := rewritten.RawField("stream"); string(raw) != "true" {
		t.Fatal("stream conversion missing")
	}
	rewritten.Clear()
	if raw, _ := right.RawField("stream"); string(raw) != "false" {
		t.Fatal("stream conversion changed retry input")
	}
	if raw, _ := source.RawField("messages"); !bytes.Contains(raw, []byte("hello")) {
		t.Fatal("stream conversion cleared source messages")
	}
}

func TestContinuationProjectionPreservesFirstIncompatibleNamespace(t *testing.T) {
	r, err := DecodeChatRequest(strings.NewReader(`{"model":"m","messages":[{"role":"assistant","tool_calls":[{"extra_content":{"anthropic":{}}}]},{"role":"assistant","extra_content":{"google":{},"openai":{"reasoning":true}}}]}`), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Clear()
	for _, tc := range []struct {
		kind  contract.Type
		field string
	}{
		{contract.TypeOpenAICompatible, ""}, {contract.TypeGoogleGemini, "extra_content.anthropic"}, {contract.TypeAnthropicCompatible, "extra_content.google"}, {contract.TypeOpenAIResponses, "extra_content.anthropic"},
	} {
		err := r.CheckContinuation(tc.kind)
		if tc.field == "" {
			if err != nil {
				t.Fatal(err)
			}
			continue
		}
		reason, ok := err.(*contract.RequestRejection)
		if !ok || reason.Field != tc.field {
			t.Fatalf("kind %v field: %v", tc.kind, err)
		}
	}
}
