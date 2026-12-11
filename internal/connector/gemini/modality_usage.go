package gemini

import (
	"bytes"
	"encoding/json"

	"github.com/waiting-here/NonbiriAPI/internal/connector/chatwire"
	contract "github.com/waiting-here/NonbiriAPI/internal/connector/contract"
)

func modalityCounts(raw []byte) ([4]int64, string, error) {
	var tokens [4]int64
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return tokens, contract.ModalityMissing, nil
	}
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) != nil || list == nil || len(list) > 4 {
		return tokens, contract.ModalityInvalid, nil
	}
	seen := [4]bool{}
	for _, item := range list {
		fields, err := chatwire.Object(item)
		if err != nil {
			return [4]int64{}, contract.ModalityInvalid, nil
		}
		if !protoField(fields, "tokenCount", "token_count") {
			return [4]int64{}, "", chatwire.ErrProtocol
		}
		var modality string
		if json.Unmarshal(fields["modality"], &modality) != nil {
			return [4]int64{}, contract.ModalityInvalid, nil
		}
		index := -1
		switch modality {
		case "TEXT":
			index = 0
		case "IMAGE":
			index = 1
		case "AUDIO":
			index = 2
		case "VIDEO":
			index = 3
		default:
			return [4]int64{}, contract.ModalityUnknown, nil
		}
		n, ok := chatwire.Integer(fields["tokenCount"])
		if !ok || seen[index] {
			return [4]int64{}, contract.ModalityInvalid, nil
		}
		seen[index] = true
		tokens[index] = n
	}
	return tokens, "", nil
}

func modalityList(raw []byte, total int64) ([4]int64, string, error) {
	tokens, reason, err := modalityCounts(raw)
	if err != nil || reason != "" {
		return tokens, reason, err
	}
	remaining := total
	for _, n := range tokens {
		if n > remaining {
			return [4]int64{}, contract.ModalityInvalid, nil
		}
		remaining -= n
	}
	if remaining != 0 {
		return [4]int64{}, contract.ModalityIncomplete, nil
	}
	return tokens, "", nil
}

func normalizeModalities(usage *contract.Usage, root map[string]json.RawMessage, prompt, candidates, thought int64) error {
	m := &usage.Modalities
	if raw, exists := root["promptTokensDetails"]; exists {
		input, reason, err := modalityList(raw, prompt)
		if err != nil {
			return err
		}
		read := [4]int64{}
		if reason == "" && (usage.CacheReadInputTokens > 0 || len(root["cacheTokensDetails"]) > 0) {
			if len(root["cacheTokensDetails"]) == 0 {
				reason = contract.ModalityCacheUnknown
			} else {
				read, reason, err = modalityList(root["cacheTokensDetails"], usage.CacheReadInputTokens)
				if err != nil {
					return err
				}
			}
		}
		if reason == "" {
			for i, n := range read {
				if n > input[i] {
					reason = contract.ModalityMismatch
					break
				}
				input[i] -= n
			}
		}
		m.InputReason = reason
		if reason == "" {
			m.Input[0] = input
			m.Input[2] = read
			m.InputPresent = true
		}
	}
	if raw, exists := root["candidatesTokensDetails"]; exists {
		output, reason, err := modalityList(raw, candidates)
		if err != nil {
			return err
		}
		// candidatesTokensDetails excludes thoughts. No standard field classifies
		// those tokens by modality, so a positive thought count needs fallback.
		if reason == "" && thought > 0 {
			reason = contract.ModalityReasoningUnknown
		}
		m.OutputReason = reason
		if reason == "" {
			m.Output = output
			m.OutputPresent = true
		}
	}
	return nil
}
