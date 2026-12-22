package openai

import (
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func TestOptionalSamplingBoundaries(t *testing.T) {
	names := []string{"presence_penalty", "frequency_penalty", "temperature", "top_p", "top_k", "seed"}
	if !reflect.DeepEqual(contract.SamplingAll.Names(), names) || contract.SamplingField("Top_P") != 0 || contract.SamplingField("sampling.seed") != 0 {
		t.Fatal("unstable public field set")
	}
	for i, name := range names {
		field := contract.SamplingField(name)
		if field != 1<<i {
			t.Errorf("storage bit changed for %s", name)
		}
		for _, token := range []string{"null", "false", "{}", "[]", `"0"`, `""`, "1e999999999999999999999"} {
			if field.ValidValue([]byte(token)) || field.ValidGatewayValue([]byte(token)) {
				t.Errorf("%s accepted %s", name, token)
			}
		}
	}
	for _, tc := range []struct {
		key                    string
		good, bad, gatewayOnly []string
	}{
		{"presence_penalty", []string{"-2", "0.000", "2E-000", "1e-9999999999999999999999", "-20.000e-1"}, []string{"2.00000000000000001", "-2.00000000000000001", "-20001e-4"}, nil},
		{"frequency_penalty", []string{"0.37", "-0", "1.9999999999999999999999"}, []string{"3", "-2.1"}, nil},
		{"temperature", []string{"0", "2.0", "20e-1", "-0.0"}, []string{"-1e-9000", "2.00000000000000001"}, nil},
		{"top_p", []string{"1", "0e+999999999999999999999", "0.01E2", "100.00e-2"}, []string{"1.00000000000000001", "-1e-999999999999999999999", "1001e-3"}, nil},
		{"top_k", []string{"1", "2147483647"}, []string{"-1", "1.00000000000000001", "2147483648", "1e-9999999999999999999999"}, []string{"0", "0.0", "10.0e-1", "21.47483647e8"}},
		{"seed", []string{"-1", "0", "-9007199254740991", "9007199254740991"}, []string{"9007199254740992", "-9007199254740992", "0.001", "9007199254740991.00001"}, []string{"-0.0", "-90071992547409910e-1", "1e15"}},
	} {
		for i, set := range [][]string{tc.good, tc.bad, tc.gatewayOnly} {
			for _, value := range set {
				field := contract.SamplingField(tc.key)
				if field.ValidValue([]byte(value)) != (i == 0) || field.ValidGatewayValue([]byte(value)) != (i != 1) {
					t.Errorf("unexpected range for %s=%s", tc.key, value)
				}
			}
		}
	}
}

func TestOptionalSamplingBorrowsOnlyExactTopLevelNames(t *testing.T) {
	const fields = `,"frequency_penalty":0,"presence_penalty":null,"Top_p":0,"temperature":0.12500000000000000001,"seed":-1,"metadata":{"frequency_penalty":0.37},"manual0":2}`
	chat, err := DecodeChatRequest(strings.NewReader(`{"model":"m","messages":[{"role":"user","content":"hello"}]`+fields), MaxRequestBodyBytes)
	if err != nil {
		t.Fatal(err)
	}
	defer chat.Clear()
	response, err := DecodeInferenceRequest(strings.NewReader(`{"model":"m","input":"hello"`+fields), contract.OperationResponses, MaxRequestBodyBytes)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Clear()
	exclusions := make([]string, 32)
	for i := range exclusions {
		exclusions[i] = fmt.Sprintf("manual%d", i)
	}
	if err := chat.ExcludeFields(exclusions); err != nil {
		t.Fatal(err)
	}
	if err := response.ExcludeFields(exclusions); err != nil {
		t.Fatal(err)
	}
	want := contract.SamplingFrequencyPenalty | contract.SamplingTemperature | contract.SamplingSeed
	for _, f := range []SamplingFields{chat.SamplingFields(), response.SamplingFields()} {
		if f.Valid != want || f.Present != want|contract.SamplingPresencePenalty {
			t.Fatalf("unexpected fields %+v", f)
		}
	}
	first := chat.BorrowWithoutSampling(contract.SamplingFrequencyPenalty)
	second := response.BorrowWithoutSampling(contract.SamplingFrequencyPenalty)
	if !first.FieldExcluded("manual31") || first.FieldExcluded("frequency_penalty") {
		t.Fatal("changed manual policy")
	}
	for _, r := range []interface {
		LogicalBody() ([]byte, error)
		Clear()
	}{first, second} {
		body, err := r.LogicalBody()
		if err != nil {
			t.Fatal(err)
		}
		wire := string(body)
		if strings.Contains(wire, "manual0") || !strings.Contains(wire, `"presence_penalty":null`) || !strings.Contains(wire, `"Top_p":0`) || !strings.Contains(wire, "0.12500000000000000001") || strings.Count(wire, "frequency_penalty") != 1 || !strings.Contains(wire, "0.37") {
			t.Fatalf("bad field selection %s", wire)
		}
		r.Clear()
	}
	if chat.SamplingFields().Valid != want || response.SamplingFields().Valid != want {
		t.Fatal("a borrowed attempt changed its caller")
	}
}
